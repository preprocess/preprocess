// One live sync Durable Object per organization (docs/design/11-live-sync.md).
//
// It holds a projection of the organization's synced rows in its SQLite,
// rebuilt from Postgres whenever it is lost, and serves it to the app's
// tabs over hibernating WebSockets. Postgres stays the source of truth: every
// change there is stamped with a gap-free, commit-ordered version (migration
// 0058), and this object reads changes after its cursor (pull). A poke from
// the API after a commit only says "pull now"; a lost poke delays a change
// until the next poke or alarm, never drops it.
//
// Each connection is sent only rows of the agents its person may see, by the
// rule in access.ts. When roles, groups or grants change, the organization's
// access version moves, and every connection's visibility is worked out
// again: rows it lost are deleted, rows it gained are sent. If visibility
// can't be worked out, the connection is closed (fail closed).

import { DurableObject } from "cloudflare:workers";
import { orgId, withOrg, withoutOrgRead } from "@preprocess/db/client";
import { agents } from "@preprocess/db/schema/access";
import { member, session } from "@preprocess/db/schema/auth";
import {
  CLOSE,
  SNAPSHOT_CHUNK,
  type ChangeKind,
  type ClientMessage,
  type ServerMessage,
  type SyncCase,
  type SyncDelete,
  type SyncRow,
} from "@preprocess/sync/protocol";
import { and, gt, inArray } from "drizzle-orm";

import { visibleAgents } from "../access.ts";
import type { OrgRole } from "../caller.ts";
import type { Env } from "../env.ts";
import { casesAfter, changedCases, syncHead } from "./projection.ts";
import { reportSync } from "./health.ts";
import { mayHear } from "./notices.ts";

/** Changes read from Postgres per query. */
const PULL_BATCH = 1000;
/** Backfill page size. */
const BACKFILL_BATCH = 2000;
// The most rows a page carries as its first snapshot; more stream instead.
const SEED_MAX_ROWS = 1000;
/** While any tab is connected: pull, recheck access and sessions. */
export const ALARM_MS = 30_000;
/** Deletes kept for catch-up; older ones move the horizon. */
const TOMBSTONE_KEEP = 10_000;

type Conn = {
  id: string;
  userId: string;
  sessionId: string;
  expiresAt: number;
  // null: every agent (Owner, Admin, Developers).
  agents: string[] | null;
  cursor: number;
  ready: boolean;
};

type Attachment = { conn: string };

type StoredRow = {
  entity: string;
  id: string;
  agent_id: string;
  v: number;
  data: string | null;
};

export class OrgSync extends DurableObject<Env> {
  #sql = this.ctx.storage.sql;
  #chain: Promise<unknown> = Promise.resolve();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.#sql.exec(`
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS rows (
        entity TEXT NOT NULL, id TEXT NOT NULL, agent_id TEXT NOT NULL,
        v INTEGER NOT NULL, data TEXT, PRIMARY KEY (entity, id));
      CREATE INDEX IF NOT EXISTS rows_v ON rows (v);
      CREATE INDEX IF NOT EXISTS rows_agent ON rows (agent_id);
      CREATE TABLE IF NOT EXISTS conns (
        id TEXT PRIMARY KEY, user_id TEXT NOT NULL, session_id TEXT NOT NULL,
        expires_at INTEGER NOT NULL, agents TEXT, cursor INTEGER NOT NULL,
        ready INTEGER NOT NULL);
    `);
  }

  // Work that reads or moves the projection or a connection's cursor runs
  // one at a time, so frames to a connection never interleave.
  #serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.#chain.then(fn, fn);
    this.#chain = run.catch(() => {});
    return run;
  }

  #meta(key: string): string | null {
    const row = this.#sql
      .exec<{ value: string }>("SELECT value FROM meta WHERE key = ?", key)
      .toArray()[0];
    return row?.value ?? null;
  }

  #setMeta(key: string, value: string | number) {
    this.#sql.exec(
      "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
      key,
      String(value),
    );
  }

  #num(key: string) {
    return Number(this.#meta(key) ?? 0);
  }

  // The organization this object serves, fixed by the first call. A call
  // naming another organization is refused: one object never serves two.
  #claim(org: string) {
    const held = this.#meta("org");
    if (held === null) this.#setMeta("org", org);
    if (held === null || held === org) return true;
    console.error(JSON.stringify({ event: "sync.wrong_organization" }));
    return false;
  }

  get #org() {
    const org = this.#meta("org");
    if (!org) throw new Error("sync object has no organization");
    return orgId(org);
  }

  // A tab connects. The API Worker has already checked the session and the
  // membership; these headers come only from it, through the binding.
  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname !== "/connect")
      return new Response("not found", { status: 404 });
    const org = request.headers.get("x-sync-org");
    const userId = request.headers.get("x-sync-user");
    const sessionId = request.headers.get("x-sync-session");
    const expiresAt = Number(request.headers.get("x-sync-expires"));
    if (!org || !userId || !sessionId || !expiresAt)
      return new Response("missing identity", { status: 400 });
    if (request.headers.get("upgrade") !== "websocket")
      return new Response("expected websocket", { status: 426 });
    if (!this.#claim(org))
      return new Response("wrong organization", { status: 403 });
    const pair = new WebSocketPair();
    const id = crypto.randomUUID();
    this.#sql.exec(
      "INSERT INTO conns (id, user_id, session_id, expires_at, agents, cursor, ready) VALUES (?, ?, ?, ?, NULL, 0, 0)",
      id,
      userId,
      sessionId,
      expiresAt,
    );
    this.ctx.acceptWebSocket(pair[1], [userId]);
    pair[1].serializeAttachment({ conn: id } satisfies Attachment);
    if ((await this.ctx.storage.getAlarm()) === null)
      await this.ctx.storage.setAlarm(Date.now() + ALARM_MS);
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  override async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer) {
    let message: ClientMessage;
    try {
      message = JSON.parse(
        typeof raw === "string" ? raw : new TextDecoder().decode(raw),
      ) as ClientMessage;
    } catch {
      ws.close(1003, "bad frame");
      return;
    }
    if (message.t !== "hello") return;
    await this.#serial(() => this.#hello(ws, message));
  }

  override webSocketClose(ws: WebSocket) {
    this.#forget(ws);
  }

  override webSocketError(ws: WebSocket) {
    this.#forget(ws);
  }

  #forget(ws: WebSocket) {
    const conn = this.#connId(ws);
    if (conn) this.#sql.exec("DELETE FROM conns WHERE id = ?", conn);
  }

  #connId(ws: WebSocket) {
    return (ws.deserializeAttachment() as Attachment | null)?.conn ?? null;
  }

  #conn(id: string): Conn | null {
    const row = this.#sql
      .exec<{
        id: string;
        user_id: string;
        session_id: string;
        expires_at: number;
        agents: string | null;
        cursor: number;
        ready: number;
      }>("SELECT * FROM conns WHERE id = ?", id)
      .toArray()[0];
    if (!row) return null;
    return {
      id: row.id,
      userId: row.user_id,
      sessionId: row.session_id,
      expiresAt: row.expires_at,
      agents: row.agents === null ? null : (JSON.parse(row.agents) as string[]),
      cursor: row.cursor,
      ready: row.ready === 1,
    };
  }

  #sockets(): { ws: WebSocket; conn: Conn }[] {
    return this.ctx.getWebSockets().flatMap((ws) => {
      const id = this.#connId(ws);
      const conn = id ? this.#conn(id) : null;
      if (!conn) {
        ws.close(CLOSE.unauthorized, "unknown connection");
        return [];
      }
      return [{ ws, conn }];
    });
  }

  #send(ws: WebSocket, message: ServerMessage) {
    try {
      ws.send(JSON.stringify(message));
    } catch {
      // The socket is closing; its close event forgets it.
    }
  }

  #close(ws: WebSocket, code: number, reason: string) {
    this.#forget(ws);
    try {
      ws.close(code, reason);
    } catch {
      // Already closed.
    }
  }

  /**
   * The API, after a commit that may have changed synced rows or access, and
   * with what else it changed (change notices).
   */
  async poke(org: string, kinds: readonly string[] = []): Promise<boolean> {
    if (!this.#claim(org)) return false;
    if (this.ctx.getWebSockets().length > 0)
      await this.#serial(async () => {
        await this.#pullAndSend();
        if (kinds.length) await this.#notify([...new Set(kinds)]);
      });
    return true;
  }

  // Send each connection the notices it may hear: agent kinds by the
  // agents it may see (already rechecked by the pull), and only for agents
  // of this organization; settings kinds by its person's role, read now.
  // When Postgres can't answer, nobody hears anything (fail closed); a lost
  // notice only delays a refresh.
  async #notify(kinds: readonly string[]) {
    const sockets = this.#sockets().filter((s) => s.conn.ready);
    if (!sockets.length) return;
    const named = [
      ...new Set(kinds.flatMap((kind) => kind.split(":").slice(1, 2))),
    ];
    let known: { agents: Set<string>; roles: Map<string, OrgRole> };
    try {
      known = await withOrg(this.env, this.#org, async (tx) => {
        const roles = await tx
          .select({ userId: member.userId, role: member.role })
          .from(member)
          .where(
            inArray(member.userId, [
              ...new Set(sockets.map((s) => s.conn.userId)),
            ]),
          );
        const ours = named.length
          ? await tx
              .select({ id: agents.id })
              .from(agents)
              .where(inArray(agents.id, named))
          : [];
        return {
          agents: new Set(ours.map((a) => a.id)),
          roles: new Map(roles.map((r) => [r.userId, r.role as OrgRole])),
        };
      });
    } catch (error) {
      console.error(
        JSON.stringify({ event: "sync.notify_failed", error: String(error) }),
      );
      reportSync(this.env, "access_failed");
      return;
    }
    for (const { ws, conn } of sockets) {
      const heard = kinds.filter(
        (kind): kind is ChangeKind =>
          mayHear(kind, conn.agents, known.roles.get(conn.userId)) &&
          (kind.startsWith("settings:") ||
            kind === "directory" ||
            known.agents.has(kind.slice(kind.indexOf(":") + 1))),
      );
      if (heard.length) this.#send(ws, { t: "changed", kinds: heard });
    }
  }

  override async alarm() {
    if (this.ctx.getWebSockets().length === 0) return;
    await this.#serial(async () => {
      await this.#pullAndSend(true);
      await this.#checkSessions();
    });
    await this.ctx.storage.setAlarm(Date.now() + ALARM_MS);
  }

  // People's visibility, by the rule in access.ts. null: not a member any
  // more. Throws when Postgres can't answer.
  async #access(
    userIds: string[],
  ): Promise<Map<string, string[] | null | false>> {
    return withOrg(this.env, this.#org, async (tx) => {
      const roles = await tx
        .select({ userId: member.userId, role: member.role })
        .from(member)
        .where(inArray(member.userId, userIds));
      const result = new Map<string, string[] | null | false>(
        userIds.map((id) => [id, false]),
      );
      for (const { userId, role } of roles)
        result.set(
          userId,
          await visibleAgents(tx, {
            type: "person",
            userId,
            role: role as OrgRole,
          }),
        );
      return result;
    });
  }

  // Read what changed in Postgres after the cursor into the projection;
  // backfill it first when it is new. Returns whether access may have
  // changed.
  async #pull(): Promise<boolean> {
    let epoch = this.#meta("epoch");
    if (epoch === null) {
      await this.#backfill();
      epoch = this.#meta("epoch");
    }
    for (;;) {
      const cursor = this.#num("cursor");
      const { head, changes } = await withOrg(
        this.env,
        this.#org,
        async (tx) => ({
          head: await syncHead(tx),
          changes: await changedCases(tx, cursor, PULL_BATCH),
        }),
      );
      if (head.version < cursor) {
        // Postgres is behind the projection (a restore): start a new epoch.
        reportSync(this.env, "rebuild");
        await this.#rebuild();
        return true;
      }
      this.ctx.storage.transactionSync(() => {
        for (const change of changes)
          this.#store(change.id, change.version, change.data);
        if (changes.length) this.#setMeta("cursor", changes.at(-1)!.version);
        this.#pruneTombstones();
      });
      if (changes.length < PULL_BATCH) {
        const accessChanged = head.access !== this.#num("access");
        this.#setMeta("access", head.access);
        return accessChanged;
      }
    }
  }

  #store(id: string, version: number, data: SyncCase | null) {
    if (data)
      this.#sql.exec(
        "INSERT INTO rows (entity, id, agent_id, v, data) VALUES ('case', ?, ?, ?, ?) ON CONFLICT (entity, id) DO UPDATE SET agent_id = excluded.agent_id, v = excluded.v, data = excluded.data",
        id,
        data.agentId,
        version,
        JSON.stringify(data),
      );
    else
      this.#sql.exec(
        "UPDATE rows SET v = ?, data = NULL WHERE entity = 'case' AND id = ?",
        version,
        id,
      );
  }

  // Keep the newest deletes; a client whose cursor is older than the ones
  // dropped gets a full snapshot instead of a catch-up.
  #pruneTombstones() {
    const count = this.#sql
      .exec<{ n: number }>("SELECT count(*) AS n FROM rows WHERE data IS NULL")
      .one().n;
    if (count <= TOMBSTONE_KEEP) return;
    const edge = this.#sql
      .exec<{ v: number }>(
        "SELECT v FROM rows WHERE data IS NULL ORDER BY v DESC LIMIT 1 OFFSET ?",
        TOMBSTONE_KEEP,
      )
      .one().v;
    this.#sql.exec("DELETE FROM rows WHERE data IS NULL AND v <= ?", edge);
    this.#setMeta("horizon", Math.max(this.#num("horizon"), edge));
  }

  // Fill an empty projection from Postgres. The head is read first, so any
  // change after it is pulled again afterwards; storing a row twice is
  // harmless.
  async #backfill() {
    const head = await withOrg(this.env, this.#org, syncHead);
    let after = "";
    for (;;) {
      const page = await withOrg(this.env, this.#org, (tx) =>
        casesAfter(tx, after, BACKFILL_BATCH),
      );
      this.ctx.storage.transactionSync(() => {
        for (const row of page) this.#store(row.data.id, row.version, row.data);
      });
      if (page.length < BACKFILL_BATCH) break;
      after = page.at(-1)!.data.id;
    }
    this.ctx.storage.transactionSync(() => {
      this.#setMeta("cursor", head.version);
      this.#setMeta("access", head.access);
      this.#setMeta("horizon", head.version);
      this.#setMeta("epoch", crypto.randomUUID());
    });
    reportSync(this.env, "backfill");
  }

  // Throw the projection away and build it again. Connected tabs reconnect
  // and get the new epoch's snapshot.
  async #rebuild() {
    this.ctx.storage.transactionSync(() => {
      this.#sql.exec("DELETE FROM rows");
      for (const key of ["epoch", "cursor", "horizon", "access"])
        this.#sql.exec("DELETE FROM meta WHERE key = ?", key);
    });
    for (const { ws } of this.#sockets())
      this.#close(ws, CLOSE.rebuilding, "rebuilding");
    await this.#backfill();
  }

  // With `beat`, a connection with nothing new still gets an empty frame at
  // its cursor: a client that missed a frame sees the gap within one alarm.
  async #pullAndSend(beat = false) {
    const accessChanged = await this.#pull();
    if (accessChanged) await this.#recheckAccess();
    const cursor = this.#num("cursor");
    for (const { ws, conn } of this.#sockets()) {
      if (!conn.ready) continue;
      if (conn.cursor >= cursor) {
        if (beat)
          this.#send(ws, {
            t: "changes",
            from: conn.cursor,
            to: conn.cursor,
            upserts: [],
            deletes: [],
          });
        continue;
      }
      const { upserts, deletes } = this.#between(
        conn.cursor,
        cursor,
        conn.agents,
      );
      this.#send(ws, {
        t: "changes",
        from: conn.cursor,
        to: cursor,
        upserts,
        deletes,
      });
      this.#sql.exec(
        "UPDATE conns SET cursor = ? WHERE id = ?",
        cursor,
        conn.id,
      );
    }
  }

  // Rows changed in (from, to] that these agents' rows include.
  #between(from: number, to: number, agents: string[] | null) {
    const stored = this.#sql
      .exec<StoredRow>(
        "SELECT * FROM rows WHERE v > ? AND v <= ? ORDER BY v",
        from,
        to,
      )
      .toArray();
    const seen = agents === null ? null : new Set(agents);
    const upserts: SyncRow[] = [];
    const deletes: SyncDelete[] = [];
    for (const row of stored) {
      if (seen && !seen.has(row.agent_id)) continue;
      if (row.data === null) deletes.push({ entity: "case", id: row.id });
      else upserts.push(this.#row(row));
    }
    return { upserts, deletes };
  }

  #row(row: StoredRow): SyncRow {
    return {
      entity: "case",
      id: row.id,
      v: row.v,
      data: JSON.parse(row.data!) as SyncCase,
    };
  }

  // Live rows these agents' rows include, by id, in chunks.
  *#visibleRows(agents: string[] | null, only?: string[]) {
    const seen = agents === null ? null : new Set(agents);
    const want = only ? new Set(only) : null;
    let after = "";
    for (;;) {
      const page = this.#sql
        .exec<StoredRow>(
          "SELECT * FROM rows WHERE data IS NOT NULL AND id > ? ORDER BY id LIMIT ?",
          after,
          SNAPSHOT_CHUNK * 4,
        )
        .toArray();
      const rows = page.filter(
        (r) =>
          (!seen || seen.has(r.agent_id)) && (!want || want.has(r.agent_id)),
      );
      for (let i = 0; i < rows.length; i += SNAPSHOT_CHUNK)
        yield rows.slice(i, i + SNAPSHOT_CHUNK).map((r) => this.#row(r));
      if (page.length < SNAPSHOT_CHUNK * 4) return;
      after = page.at(-1)!.id;
    }
  }

  // Bring the projection up to date and work out what one person may see:
  // the agents, null for every agent, or false when they aren't a member.
  async #visibility(userId: string): Promise<string[] | null | false> {
    const accessChanged = await this.#pull();
    if (accessChanged) await this.#recheckAccess();
    return (await this.#access([userId])).get(userId) ?? null;
  }

  /**
   * The frames a hello with no epoch gets, for the page to render with
   * before its socket opens (design doc 11, Seeding). Null when the person
   * isn't a member or the snapshot is larger than a page should carry; the
   * socket sends it then.
   */
  async seed(org: string, userId: string): Promise<ServerMessage[] | null> {
    if (!this.#claim(org)) return null;
    return this.#serial(async () => {
      const visible = await this.#visibility(userId);
      if (visible === false) return null;
      const epoch = this.#meta("epoch")!;
      const frames: ServerMessage[] = [{ t: "reset", epoch }];
      let count = 0;
      for (const rows of this.#visibleRows(visible)) {
        count += rows.length;
        if (count > SEED_MAX_ROWS) return null;
        frames.push({ t: "rows", rows });
      }
      frames.push({
        t: "ready",
        epoch,
        cursor: this.#num("cursor"),
        access: await accessToken(visible),
      });
      return frames;
    });
  }

  async #hello(ws: WebSocket, hello: ClientMessage) {
    const id = this.#connId(ws);
    const conn = id ? this.#conn(id) : null;
    if (!conn) return this.#close(ws, CLOSE.unauthorized, "unknown connection");
    let agents: string[] | null;
    try {
      const visible = await this.#visibility(conn.userId);
      if (visible === false)
        return this.#close(ws, CLOSE.unauthorized, "not a member");
      agents = visible;
    } catch (error) {
      console.error(
        JSON.stringify({ event: "sync.hello_failed", error: String(error) }),
      );
      reportSync(this.env, "access_failed");
      return this.#close(ws, CLOSE.accessUnknown, "access unknown");
    }
    reportSync(this.env, "hello");
    const epoch = this.#meta("epoch")!;
    const cursor = this.#num("cursor");
    const horizon = this.#num("horizon");
    const access = await accessToken(agents);
    // Resuming needs the same epoch, a cursor whose deletes are still kept,
    // and the visibility the client's rows were sent under.
    const resume =
      hello.epoch === epoch &&
      hello.access === access &&
      hello.cursor >= horizon &&
      hello.cursor <= cursor;
    if (!resume) {
      if (hello.epoch !== null) reportSync(this.env, "resync");
      this.#send(ws, { t: "reset", epoch });
      for (const rows of this.#visibleRows(agents))
        this.#send(ws, { t: "rows", rows });
    } else {
      if (hello.epoch !== null && hello.cursor < conn.cursor)
        reportSync(this.env, "gap");
      // A known connection whose visibility changed while it was away gets
      // what it lost and gained as part of its catch-up.
      const { upserts, deletes } = this.#between(hello.cursor, cursor, agents);
      for (let i = 0; i < Math.max(upserts.length, 1); i += SNAPSHOT_CHUNK)
        this.#send(ws, {
          t: "rows",
          rows: upserts.slice(i, i + SNAPSHOT_CHUNK),
          ...(i === 0 && { deletes }),
        });
    }
    this.#send(ws, { t: "ready", epoch, cursor, access });
    this.#sql.exec(
      "UPDATE conns SET agents = ?, cursor = ?, ready = 1 WHERE id = ?",
      agents === null ? null : JSON.stringify(agents),
      cursor,
      conn.id,
    );
  }

  // Roles, groups or grants changed: work out every connection's visibility
  // again and send each the rows it lost and gained. A connection whose
  // visibility can't be worked out is closed.
  async #recheckAccess() {
    const sockets = this.#sockets().filter((s) => s.conn.ready);
    if (!sockets.length) return;
    let access: Map<string, string[] | null | false>;
    try {
      access = await this.#access([
        ...new Set(sockets.map((s) => s.conn.userId)),
      ]);
    } catch (error) {
      console.error(
        JSON.stringify({ event: "sync.access_failed", error: String(error) }),
      );
      reportSync(this.env, "access_failed");
      for (const { ws } of sockets)
        this.#close(ws, CLOSE.accessUnknown, "access unknown");
      return;
    }
    for (const { ws, conn } of sockets) {
      const next = access.get(conn.userId);
      if (next === false || next === undefined) {
        this.#close(ws, CLOSE.unauthorized, "not a member");
        continue;
      }
      const before = conn.agents === null ? null : new Set(conn.agents);
      const after = next === null ? null : new Set(next);
      const deletes: SyncDelete[] = [];
      if (after !== null) {
        for (const rows of this.#visibleRows(conn.agents))
          for (const row of rows)
            if (!after.has(row.data.agentId))
              deletes.push({ entity: "case", id: row.id });
      }
      const gained =
        before === null
          ? []
          : after === null
            ? null
            : [...after].filter((a) => !before.has(a));
      const upserts: SyncRow[] = [];
      if (gained === null || gained.length)
        for (const rows of this.#visibleRows(next ?? null, gained ?? undefined))
          for (const row of rows)
            if (!before || !before.has(row.data.agentId)) upserts.push(row);
      this.#send(ws, {
        t: "changes",
        from: conn.cursor,
        to: conn.cursor,
        upserts,
        deletes,
        access: await accessToken(next ?? null),
      });
      this.#send(ws, { t: "changed", kinds: ["directory"] });
      this.#sql.exec(
        "UPDATE conns SET agents = ? WHERE id = ?",
        next === null ? null : JSON.stringify(next),
        conn.id,
      );
    }
  }

  // Close tabs whose session expired or was signed out.
  async #checkSessions() {
    const sockets = this.#sockets();
    if (!sockets.length) return;
    const now = Date.now();
    const ids = [...new Set(sockets.map((s) => s.conn.sessionId))];
    let live: Set<string>;
    try {
      live = new Set(
        (
          await withoutOrgRead(this.env, "sync sessions", (tx) =>
            tx
              .select({ id: session.id })
              .from(session)
              .where(
                and(
                  inArray(session.id, ids),
                  gt(session.expiresAt, new Date(now)),
                ),
              ),
          )
        ).map((s) => s.id),
      );
    } catch (error) {
      console.error(
        JSON.stringify({ event: "sync.sessions_failed", error: String(error) }),
      );
      reportSync(this.env, "access_failed");
      for (const { ws } of sockets)
        this.#close(ws, CLOSE.accessUnknown, "access unknown");
      return;
    }
    for (const { ws, conn } of sockets)
      if (!live.has(conn.sessionId) || conn.expiresAt <= now)
        this.#close(ws, CLOSE.unauthorized, "session ended");
  }

  /** Tests: the projection's state. */
  inspect() {
    return {
      epoch: this.#meta("epoch"),
      cursor: this.#num("cursor"),
      horizon: this.#num("horizon"),
      rows: this.#sql
        .exec<{ n: number }>(
          "SELECT count(*) AS n FROM rows WHERE data IS NOT NULL",
        )
        .one().n,
      connections: this.ctx.getWebSockets().length,
    };
  }

  /** Tests and operators: drop the projection and build it again. */
  async rebuild(org: string) {
    if (!this.#claim(org)) return false;
    await this.#serial(() => this.#rebuild());
    return true;
  }
}

// Names what a connection may see, so a reconnecting client can say which
// visibility its rows were sent under. Opaque to the client.
const accessToken = async (agents: string[] | null) => {
  if (agents === null) return "all";
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode([...agents].sort().join(",")),
  );
  return [...new Uint8Array(digest).slice(0, 12)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
};

export const orgSync = (env: Env, org: string) =>
  env.ORG_SYNC.get(env.ORG_SYNC.idFromName(org));
