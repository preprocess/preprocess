// One organization's audit hash chain in a SQLite-backed Durable Object.
// append() is synchronous end to end (node:crypto's createHash, sql.exec),
// so no other request interleaves, and it skips outbox rows it already
// holds, so a drainer that crashes after appending can simply resend.
import { createHash } from "node:crypto";
import { DurableObject } from "cloudflare:workers";

export type OutboxRow = {
  seq: number;
  organization_id: string;
  action: string;
  target_type: string;
  target_id: string;
  actor_id: string | null;
  payload: string;
  created_at: string;
};

export class OrgAudit extends DurableObject {
  constructor(ctx: DurableObjectState, env: unknown) {
    super(ctx, env as never);
    ctx.storage.sql.exec(`create table if not exists chain (
      n integer primary key, outbox_seq integer not null unique,
      prev text not null, hash text not null, body text not null)`);
  }

  append(rows: OutboxRow[]) {
    const sql = this.ctx.storage.sql;
    let appended = 0;
    this.ctx.storage.transactionSync(() => {
      for (const row of [...rows].sort((a, b) => a.seq - b.seq)) {
        if (sql.exec("select 1 from chain where outbox_seq = ?", row.seq).toArray().length) continue;
        const prev = (sql.exec("select hash from chain order by n desc limit 1").toArray()[0]?.hash as string) ?? "genesis";
        const body = JSON.stringify(row);
        const hash = createHash("sha256").update(prev).update(body).digest("hex");
        sql.exec("insert into chain (outbox_seq, prev, hash, body) values (?, ?, ?, ?)", row.seq, prev, hash, body);
        appended++;
      }
    });
    return { appended };
  }

  // Can a Durable Object's SQLite hold a transaction across awaits (what
  // Better Auth's SCIM plugin needs)? Two inserts with an await between,
  // then a throw: a rollback leaves zero rows.
  async asyncTransactionProbe() {
    const sql = this.ctx.storage.sql;
    sql.exec("create table if not exists probe (n integer)");
    let error = "";
    try {
      await this.ctx.storage.transaction(async () => {
        sql.exec("insert into probe values (1)");
        await new Promise((resolve) => setTimeout(resolve, 5));
        await crypto.subtle.digest("SHA-256", new TextEncoder().encode("x"));
        sql.exec("insert into probe values (2)");
        throw new Error("rollback please");
      });
    } catch (e) {
      error = String(e);
    }
    const rowsAfterThrow = sql.exec("select count(*) n from probe").one().n;
    let sqlBegin = "";
    try {
      sql.exec("begin");
    } catch (e) {
      sqlBegin = String(e);
    }
    return { error, rowsAfterThrow, sqlBegin };
  }

  chain() {
    const rows = this.ctx.storage.sql.exec("select n, outbox_seq, prev, hash, body from chain order by n").toArray();
    let prev = "genesis";
    let valid = true;
    for (const row of rows) {
      const hash = createHash("sha256").update(prev).update(row.body as string).digest("hex");
      if (row.prev !== prev || row.hash !== hash) valid = false;
      prev = row.hash as string;
    }
    return { length: rows.length, valid, actions: rows.map((r) => JSON.parse(r.body as string).action) };
  }
}
