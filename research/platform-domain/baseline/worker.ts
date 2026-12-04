import { DurableObject } from "cloudflare:workers";
import { decide, type Row } from "./modelled.ts";

/**
 * The hand-rolled comparison: one Durable Object per case holding its events
 * and state in SQLite, deciding commands itself, and writing the case's list
 * row to the same D1 table after it replies. No framework; the same checks.
 */
interface Env {
  CasesDatabase: D1Database;
  CaseObject: DurableObjectNamespace<CaseObject>;
}

type Actor =
  | { _tag: "Person"; orgId: string; userId: string; role: string; agents: Array<string> }
  | { _tag: "Agent"; orgId: string; agentId: string }
  | { _tag: "System"; name: string };

interface State {
  orgId: string;
  agentId: string;
  title: string;
  status: string;
  assignees: Array<string>;
  answers: Record<string, { value: string; source: "agent" | "person"; confirmed: boolean }>;
  messages: number;
  lastMessage: string | null;
  updatedAt: number;
}

const seesAgent = (actor: Actor, orgId: string, agentId: string) =>
  actor._tag === "System" ||
  (actor.orgId === orgId &&
    (actor._tag === "Agent"
      ? actor.agentId === agentId
      : actor.role === "owner" || actor.role === "admin" || actor.agents.includes(agentId)));

const TERMINAL = ["completed", "failed", "cancelled"];

export class CaseObject extends DurableObject<Env> {
  sql = this.ctx.storage.sql;
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS events (seq INTEGER PRIMARY KEY, type TEXT NOT NULL, by TEXT NOT NULL, at INTEGER NOT NULL, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS state (id INTEGER PRIMARY KEY CHECK (id = 1), json TEXT NOT NULL, version INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS mevents (seq INTEGER PRIMARY KEY, type TEXT NOT NULL, by TEXT NOT NULL, at INTEGER NOT NULL, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS mstate (id INTEGER PRIMARY KEY CHECK (id = 1), json TEXT NOT NULL, version INTEGER NOT NULL);`);
  }

  private load(): { state: State | null; version: number } {
    const row = this.sql.exec<{ json: string; version: number }>("SELECT json, version FROM state").toArray()[0];
    return row ? { state: JSON.parse(row.json), version: row.version } : { state: null, version: 0 };
  }

  async command(caseId: string, actor: Actor, cmd: any): Promise<{ ok: true; version: number } | { ok: false; error: string }> {
    const { state, version } = this.load();
    const by = actor._tag === "Person" ? `person:${actor.userId}` : actor._tag === "Agent" ? `agent:${actor.agentId}` : `system:${actor.name}`;
    let next: State;
    if (cmd._tag === "OpenCase") {
      if (state) return { ok: false, error: "CaseExists" };
      if (!seesAgent(actor, cmd.orgId, cmd.agentId)) return { ok: false, error: "Forbidden" };
      next = { orgId: cmd.orgId, agentId: cmd.agentId, title: cmd.title, status: "queued", assignees: [], answers: {}, messages: 0, lastMessage: null, updatedAt: Date.now() };
    } else {
      if (!state || !seesAgent(actor, state.orgId, state.agentId)) return { ok: false, error: "NoSuchCase" };
      if (cmd._tag === "PostMessage") {
        next = { ...state, messages: state.messages + 1, lastMessage: String(cmd.text).slice(0, 140), updatedAt: Date.now() };
      } else if (cmd._tag === "ProposeAnswer") {
        if (actor._tag !== "Agent") return { ok: false, error: "WrongActor" };
        if (TERMINAL.includes(state.status)) return { ok: false, error: "CaseClosed" };
        const was = state.answers[cmd.field];
        if (was && (was.source === "person" || was.confirmed)) return { ok: false, error: "AnswerLocked" };
        next = { ...state, answers: { ...state.answers, [cmd.field]: { value: cmd.value, source: "agent", confirmed: false } }, updatedAt: Date.now() };
      } else if (cmd._tag === "EnterAnswer") {
        if (actor._tag !== "Person" || actor.role === "viewer") return { ok: false, error: "WrongActor" };
        if (TERMINAL.includes(state.status)) return { ok: false, error: "CaseClosed" };
        next = { ...state, answers: { ...state.answers, [cmd.field]: { value: cmd.value, source: "person", confirmed: false } }, updatedAt: Date.now() };
      } else if (cmd._tag === "ChangeStatus") {
        if (TERMINAL.includes(state.status)) return { ok: false, error: "CaseClosed" };
        next = { ...state, status: cmd.to, updatedAt: Date.now() };
      } else return { ok: false, error: "UnknownCommand" };
    }
    const v = version + 1;
    this.ctx.storage.transactionSync(() => {
      this.sql.exec("INSERT INTO events (seq, type, by, at, data) VALUES (?, ?, ?, ?, ?)", v, cmd._tag, by, next.updatedAt, JSON.stringify(cmd));
      this.sql.exec("INSERT OR REPLACE INTO state (id, json, version) VALUES (1, ?, ?)", JSON.stringify(next), v);
    });
    this.upsertRow(caseId, { ...next, pendingApprovals: 0 }, next.lastMessage, next.updatedAt, v);
    return { ok: true, version: v };
  }

  /** The same command, decided by the verified Case aggregate through Aggregate.predict (baseline/modelled.ts). */
  async modelled(caseId: string, actor: Actor, cmd: any): Promise<{ ok: true; version: number } | { ok: false; error: string }> {
    const row = this.sql.exec<{ json: string; version: number }>("SELECT json, version FROM mstate").toArray()[0];
    const decided = decide(row ? JSON.parse(row.json) : null, row?.version ?? 0, actor, { ...cmd, caseId });
    if (!decided.ok) return decided;
    const by = actor._tag === "Person" ? `person:${actor.userId}` : actor._tag === "Agent" ? `agent:${actor.agentId}` : `system:${actor.name}`;
    const at = Date.now();
    let v = row?.version ?? 0;
    this.ctx.storage.transactionSync(() => {
      for (const event of decided.events) this.sql.exec("INSERT INTO mevents (seq, type, by, at, data) VALUES (?, ?, ?, ?, ?)", ++v, event._tag, by, at, JSON.stringify(event));
      this.sql.exec("INSERT OR REPLACE INTO mstate (id, json, version) VALUES (1, ?, ?)", JSON.stringify(decided.state), v);
    });
    if (decided.row) this.upsertRow(caseId, decided.row, cmd._tag === "PostMessage" ? String(cmd.text).slice(0, 140) : null, at, v);
    return { ok: true, version: v };
  }

  /** The list row, after the reply: what the CaseIndex projection does in the Domain spike. */
  private upsertRow(caseId: string, row: Row, lastMessage: string | null, updatedAt: number, v: number) {
    this.ctx.waitUntil(
      this.env.CasesDatabase.prepare(
        `INSERT INTO cases (case_id, org_id, agent_id, title, status, assignees, pending_approvals, messages, last_message, updated_at, version)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (case_id) DO UPDATE SET status = excluded.status, assignees = excluded.assignees, pending_approvals = excluded.pending_approvals,
           messages = excluded.messages, last_message = coalesce(excluded.last_message, cases.last_message), updated_at = excluded.updated_at, version = excluded.version
         WHERE excluded.version > cases.version`,
      )
        .bind(caseId, row.orgId, row.agentId, row.title, row.status, JSON.stringify(row.assignees), row.pendingApprovals, row.messages, lastMessage, updatedAt, v)
        .run(),
    );
  }

  /** A page of the thread, straight from the event log. */
  thread(after: number, take: number) {
    return this.sql
      .exec(
        "SELECT seq, by, at, data FROM events WHERE type = 'PostMessage' AND seq > ? UNION ALL SELECT seq, by, at, data FROM mevents WHERE type = 'MessagePosted' AND seq > ? ORDER BY seq LIMIT ?",
        after,
        after,
        take,
      )
      .toArray();
  }

  bytes() {
    const events = this.sql
      .exec<{ n: number }>(
        "SELECT (SELECT coalesce(sum(length(type) + length(by) + length(data) + 16), 0) FROM events) + (SELECT coalesce(sum(length(type) + length(by) + length(data) + 16), 0) FROM mevents) AS n",
      )
      .one().n;
    return { events, databaseSize: this.ctx.storage.sql.databaseSize };
  }
}

export default {
  async fetch(request: Request, env: Env) {
    const url = new URL(request.url);
    const [, kind, caseId, op] = url.pathname.split("/");
    if ((kind !== "cases" && kind !== "modelled") || !caseId) return new Response("Not Found", { status: 404 });
    const stub = env.CaseObject.getByName(kind === "modelled" ? `modelled:${caseId}` : caseId);
    if (op === "bytes") return Response.json(await stub.bytes());
    if (op === "thread") return Response.json(await stub.thread(Number(url.searchParams.get("after") ?? 0), 50));
    const auth = request.headers.get("authorization") ?? "";
    if (!auth.startsWith("Bearer ")) return new Response("Unauthorized", { status: 401 });
    const actor = JSON.parse(atob(auth.slice(7))) as Actor;
    const input = await request.json();
    const result = kind === "modelled" ? await stub.modelled(caseId, actor, input) : await stub.command(caseId, actor, input);
    return Response.json(result, { status: result.ok ? 200 : 409 });
  },
};
