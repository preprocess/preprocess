import { DurableObject } from "cloudflare:workers";

import {
  type ApprovalBody,
  type CaseAuditBody,
  type Env,
  type IndexBody,
  OPEN_SQL,
  type OutboxRow,
  ZERO_HASH,
  canonical,
  iso,
  sha256,
} from "./shared.ts";

// One organization: groups, grants, agents, the case index, the inbox's
// approval rows and the audit chain, plus the live sync sockets. The index is
// a projection of the case objects, fed by their outboxes.
const SCHEMA = `
CREATE TABLE IF NOT EXISTS state (id INTEGER PRIMARY KEY CHECK (id = 1), org_id TEXT NOT NULL, epoch TEXT NOT NULL, version INTEGER NOT NULL, access_version INTEGER NOT NULL, audit_seq INTEGER NOT NULL, audit_hash TEXT NOT NULL, audit_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS members (user_id TEXT PRIMARY KEY, role TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS groups (id TEXT PRIMARY KEY, slug TEXT NOT NULL, name TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS group_members (group_id TEXT NOT NULL, user_id TEXT NOT NULL, PRIMARY KEY (group_id, user_id)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS group_members_user ON group_members (user_id);
CREATE TABLE IF NOT EXISTS agents (id TEXT PRIMARY KEY, slug TEXT NOT NULL, deployment_id TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS agent_grants (agent_id TEXT NOT NULL, group_id TEXT NOT NULL, level TEXT NOT NULL, PRIMARY KEY (agent_id, group_id)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS agent_grants_group ON agent_grants (group_id);
CREATE TABLE IF NOT EXISTS case_index (
  id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, agent_slug TEXT NOT NULL, environment TEXT NOT NULL, branch TEXT,
  status TEXT NOT NULL, halt_reason TEXT, waiting_on_group_id TEXT, assignee_ids TEXT NOT NULL, source TEXT NOT NULL,
  title TEXT, cost_micro_usd INTEGER NOT NULL, review_count INTEGER NOT NULL, pending_approvals INTEGER NOT NULL,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, completed_at INTEGER, version INTEGER NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS case_index_version ON case_index (version);
CREATE INDEX IF NOT EXISTS case_index_updated ON case_index (updated_at);
CREATE INDEX IF NOT EXISTS case_index_agent_updated ON case_index (agent_id, updated_at);
CREATE INDEX IF NOT EXISTS case_index_open ON case_index (status) WHERE status IN ('queued','running','waiting','halted');
CREATE TABLE IF NOT EXISTS case_cursor (case_id TEXT PRIMARY KEY, applied_seq INTEGER NOT NULL, audit_seq INTEGER NOT NULL, audit_hash TEXT NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS case_counts (agent_id TEXT NOT NULL, status TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (agent_id, status)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS approval_index (id TEXT PRIMARY KEY, case_id TEXT NOT NULL, agent_id TEXT NOT NULL, group_id TEXT, level TEXT NOT NULL, target TEXT NOT NULL, status TEXT NOT NULL, requested_at INTEGER NOT NULL, version INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS approval_index_version ON approval_index (version);
CREATE INDEX IF NOT EXISTS approval_index_pending ON approval_index (status) WHERE status = 'pending';
CREATE TABLE IF NOT EXISTS audit_events (seq INTEGER PRIMARY KEY, id TEXT NOT NULL, appended_at INTEGER NOT NULL, occurred_at INTEGER NOT NULL, actor_type TEXT NOT NULL, actor_id TEXT NOT NULL, action TEXT NOT NULL, target_type TEXT, target_id TEXT, case_id TEXT, case_seq INTEGER, case_hash TEXT, data TEXT NOT NULL, prev_hash TEXT NOT NULL, hash TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS audit_events_appended ON audit_events (appended_at);
CREATE INDEX IF NOT EXISTS audit_events_case ON audit_events (case_id) WHERE case_id IS NOT NULL;
`;

type State = { org_id: string; epoch: string; version: number; access_version: number; audit_seq: number; audit_hash: string; audit_at: number };
type Vis = { role: string; all: boolean; agents: Set<string>; groups: string[] };
type Attach = { u: string; ready: boolean; cursor: number };
type IndexRow = {
  id: string; agent_id: string; agent_slug: string; environment: string; branch: string | null; status: string;
  halt_reason: string | null; waiting_on_group_id: string | null; assignee_ids: string; source: string;
  title: string | null; cost_micro_usd: number; review_count: number; pending_approvals: number;
  created_at: number; updated_at: number; completed_at: number | null; version: number; deleted: number;
};
type AuditRow = {
  seq: number; id: string; appended_at: number; occurred_at: number; actor_type: string; actor_id: string;
  action: string; target_type: string | null; target_id: string | null; case_id: string | null;
  case_seq: number | null; case_hash: string | null; data: string; prev_hash: string; hash: string;
};
export type OrgAuditInput = Omit<CaseAuditBody, "caseId" | "caseSeq" | "caseHash"> & Partial<Pick<CaseAuditBody, "caseId" | "caseSeq" | "caseHash">>;

const COLS = ["id", "agentId", "agentSlug", "environment", "branch", "status", "haltReason", "waitingOnGroupId", "assigneeIds", "source", "title", "costMicroUsd", "createdAt", "updatedAt", "completedAt", "reviewCount", "pendingApprovals"] as const;

const fromRow = (r: IndexRow): IndexBody => ({
  id: r.id, agentId: r.agent_id, agentSlug: r.agent_slug, environment: r.environment as IndexBody["environment"],
  branch: r.branch, status: r.status as IndexBody["status"], haltReason: r.halt_reason,
  waitingOnGroupId: r.waiting_on_group_id, assigneeIds: JSON.parse(r.assignee_ids) as string[],
  source: r.source as IndexBody["source"], title: r.title, costMicroUsd: r.cost_micro_usd,
  createdAt: r.created_at, updatedAt: r.updated_at, completedAt: r.completed_at,
  reviewCount: r.review_count, pendingApprovals: r.pending_approvals,
});

// The row as the browser gets it: today's SyncCase shape (ISO timestamps).
const wire = (b: IndexBody) => ({ ...b, createdAt: iso(b.createdAt), updatedAt: iso(b.updatedAt), completedAt: iso(b.completedAt) });
// The same row as an array in COLS order, with epoch-ms timestamps.
const wireCols = (b: IndexBody) => COLS.map((k) => b[k]);

const auditBody = (r: AuditRow, organizationId: string) => ({
  organizationId, seq: r.seq, id: r.id, appendedAt: r.appended_at, occurredAt: r.occurred_at,
  actorType: r.actor_type, actorId: r.actor_id, action: r.action, targetType: r.target_type,
  targetId: r.target_id, caseId: r.case_id, caseSeq: r.case_seq, caseHash: r.case_hash,
  data: JSON.parse(r.data) as unknown,
});

const yieldTurn = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

const mulberry32 = (seed: number) => () => {
  seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

export class OrgDO extends DurableObject<Env> {
  sql: SqlStorage;
  visCache = new Map<string, Vis | null>();
  lastTo = new Map<WebSocket, number>();
  faults = { drop: 0, ackLoss: 0 };
  applied = { calls: 0, rows: 0, duplicates: 0, gaps: 0 };

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(SCHEMA);
  }

  private state(): State {
    const s = this.sql.exec<State>("SELECT * FROM state WHERE id = 1").toArray()[0];
    if (!s) throw new Error("organization not set up");
    return s;
  }

  async setup(def: { orgId: string; members: Array<{ userId: string; role: string }>; groups: Array<{ id: string; slug: string; members: string[] }>; agents: Array<{ id: string; slug: string; deploymentId: string }>; grants: Array<{ agentId: string; groupId: string; level: "operator" | "viewer" }> }) {
    this.ctx.storage.transactionSync(() => {
      this.sql.exec("INSERT OR IGNORE INTO state VALUES (1, ?, ?, 0, 0, 0, ?, 0)", def.orgId, crypto.randomUUID(), ZERO_HASH);
      for (const m of def.members) this.sql.exec("INSERT OR REPLACE INTO members VALUES (?, ?)", m.userId, m.role);
      for (const g of def.groups) {
        this.sql.exec("INSERT OR REPLACE INTO groups VALUES (?, ?, ?)", g.id, g.slug, g.slug);
        for (const u of g.members) this.sql.exec("INSERT OR IGNORE INTO group_members VALUES (?, ?)", g.id, u);
      }
      for (const a of def.agents) this.sql.exec("INSERT OR REPLACE INTO agents VALUES (?, ?, ?)", a.id, a.slug, a.deploymentId);
      for (const g of def.grants) this.sql.exec("INSERT OR REPLACE INTO agent_grants VALUES (?, ?, ?)", g.agentId, g.groupId, g.level);
      this.appendAudit({ id: `aud_${crypto.randomUUID().slice(0, 8)}`, occurredAt: Date.now(), actorType: "platform", actorId: "platform:setup", action: "organization.created", targetType: "organization", targetId: def.orgId, data: {} });
    });
    this.visCache.clear();
    return this.state();
  }

  // ---------- access ----------

  private vis(userId: string): Vis | null {
    const cached = this.visCache.get(userId);
    if (cached !== undefined) return cached;
    const m = this.sql.exec<{ role: string }>("SELECT role FROM members WHERE user_id = ?", userId).toArray()[0];
    let v: Vis | null = null;
    if (m) {
      const all = m.role === "owner" || m.role === "admin";
      const groups = this.sql.exec<{ group_id: string }>("SELECT group_id FROM group_members WHERE user_id = ?", userId).toArray().map((r) => r.group_id);
      const agents = all ? new Set<string>() : new Set(this.sql.exec<{ agent_id: string }>("SELECT DISTINCT g.agent_id FROM agent_grants g JOIN group_members gm ON gm.group_id = g.group_id WHERE gm.user_id = ?", userId).toArray().map((r) => r.agent_id));
      v = { role: m.role, all, agents, groups };
    }
    this.visCache.set(userId, v);
    return v;
  }

  private sees(v: Vis, agentId: string) {
    return v.all || v.agents.has(agentId);
  }

  private operates(userId: string, agentId: string) {
    const v = this.vis(userId);
    if (!v) return false;
    if (v.all) return true;
    return this.sql.exec("SELECT 1 FROM agent_grants g JOIN group_members gm ON gm.group_id = g.group_id WHERE gm.user_id = ? AND g.agent_id = ? AND g.level = 'operator' LIMIT 1", userId, agentId).toArray().length > 0;
  }

  async authorizeStart(userId: string, agentId: string, caseId?: string) {
    if (caseId && this.sql.exec("SELECT 1 FROM case_index WHERE id = ? AND deleted = 1", caseId).toArray().length)
      return { ok: false as const, error: "case_deleted" };
    const agent = this.sql.exec<{ slug: string; deployment_id: string }>("SELECT slug, deployment_id FROM agents WHERE id = ?", agentId).toArray()[0];
    if (!agent || !this.operates(userId, agentId)) return { ok: false as const, error: "forbidden" };
    return { ok: true as const, agentSlug: agent.slug, deploymentId: agent.deployment_id };
  }

  async authorizeCase(userId: string, caseId: string, agentId?: string) {
    const agent = agentId ?? this.sql.exec<{ agent_id: string }>("SELECT agent_id FROM case_index WHERE id = ? AND deleted = 0", caseId).toArray()[0]?.agent_id;
    if (!agent) return { ok: false as const, error: "unknown_case" };
    if (!this.operates(userId, agent)) return { ok: false as const, error: "forbidden" };
    return { ok: true as const, agentId: agent, role: this.vis(userId)!.role };
  }

  async changeAccess(op: { kind: "revoke" | "grant"; agentId: string; groupId: string; level?: "operator" | "viewer"; by: string }) {
    const sockets = this.ctx.getWebSockets();
    const before = new Map<string, Vis | null>();
    for (const ws of sockets) {
      const att = ws.deserializeAttachment() as Attach | null;
      if (att && !before.has(att.u)) before.set(att.u, this.vis(att.u));
    }
    this.ctx.storage.transactionSync(() => {
      if (op.kind === "revoke") this.sql.exec("DELETE FROM agent_grants WHERE agent_id = ? AND group_id = ?", op.agentId, op.groupId);
      else this.sql.exec("INSERT OR REPLACE INTO agent_grants VALUES (?, ?, ?)", op.agentId, op.groupId, op.level ?? "viewer");
      this.sql.exec("UPDATE state SET access_version = access_version + 1 WHERE id = 1");
      this.appendAudit({ id: `aud_${crypto.randomUUID().slice(0, 12)}`, occurredAt: Date.now(), actorType: "person", actorId: op.by, action: op.kind === "revoke" ? "agent.grant.revoked" : "agent.grant.added", targetType: "agent", targetId: op.agentId, data: { group: op.groupId, level: op.level ?? null } });
    });
    this.visCache.clear();
    const st = this.state();
    let revokedSockets = 0;
    let addedRows = 0;
    for (const ws of sockets) {
      const att = ws.deserializeAttachment() as Attach | null;
      if (!att?.ready) continue;
      const old = before.get(att.u);
      const now = this.vis(att.u);
      if (!now) { ws.close(4403, "access changed"); continue; }
      if (!old || old.all) continue;
      const removed = [...old.agents].filter((a) => !this.sees(now, a));
      const added = now.all ? null : [...now.agents].filter((a) => !old.agents.has(a));
      const at = this.lastTo.get(ws) ?? att.cursor;
      if (removed.length) {
        // One frame drops every row of those agents in the tab, instead of
        // one delete per row (an agent can have 100,000 cases).
        ws.send(JSON.stringify({ t: "changes", from: at, to: at, revokedAgents: removed, accessVersion: st.access_version }));
        revokedSockets++;
      }
      if (added?.length) {
        const rows = this.sql.exec<IndexRow>("SELECT * FROM case_index WHERE deleted = 0 AND agent_id IN (SELECT value FROM json_each(?))", JSON.stringify(added)).toArray();
        for (let i = 0; i < rows.length; i += 500) ws.send(JSON.stringify({ t: "rows", case: rows.slice(i, i + 500).map((r) => wire(fromRow(r))) }));
        addedRows += rows.length;
      }
    }
    return { accessVersion: st.access_version, revokedSockets, addedRows };
  }

  // ---------- outbox delivery from case objects ----------

  async applyCase(caseId: string, rows: OutboxRow[]) {
    if (this.faults.drop && Math.random() < this.faults.drop) throw new Error("injected: lost before apply");
    this.applied.calls++;
    const st = this.state();
    const from = st.version;
    let version = st.version;
    const cur = this.sql.exec<{ applied_seq: number; audit_seq: number; audit_hash: string }>("SELECT applied_seq, audit_seq, audit_hash FROM case_cursor WHERE case_id = ?", caseId).toArray()[0];
    let applied = cur?.applied_seq ?? 0;
    let caseAuditSeq = cur?.audit_seq ?? 0;
    let caseAuditHash = cur?.audit_hash ?? ZERO_HASH;
    const cases = new Map<string, IndexBody>();
    const approvals: ApprovalBody[] = [];
    const deletes: Array<{ id: string; agentId: string }> = [];
    const touched = new Set<string>();
    this.ctx.storage.transactionSync(() => {
      for (const r of rows) {
        if (r.seq <= applied) { this.applied.duplicates++; continue; }
        if (r.seq !== applied + 1) { this.applied.gaps++; break; }
        const body = JSON.parse(r.body) as unknown;
        if (r.kind === "index") {
          const b = body as IndexBody;
          const old = this.sql.exec<{ status: string; deleted: number }>("SELECT status, deleted FROM case_index WHERE id = ?", b.id).toArray()[0];
          if (old?.deleted) { applied = r.seq; continue; }
          version++;
          this.sql.exec(
            `INSERT INTO case_index (id, agent_id, agent_slug, environment, branch, status, halt_reason, waiting_on_group_id, assignee_ids, source, title, cost_micro_usd, review_count, pending_approvals, created_at, updated_at, completed_at, version)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT (id) DO UPDATE SET status = excluded.status, halt_reason = excluded.halt_reason, waiting_on_group_id = excluded.waiting_on_group_id,
               assignee_ids = excluded.assignee_ids, title = excluded.title, cost_micro_usd = excluded.cost_micro_usd, review_count = excluded.review_count,
               pending_approvals = excluded.pending_approvals, updated_at = excluded.updated_at, completed_at = excluded.completed_at, version = excluded.version`,
            b.id, b.agentId, b.agentSlug, b.environment, b.branch, b.status, b.haltReason, b.waitingOnGroupId, JSON.stringify(b.assigneeIds), b.source, b.title, b.costMicroUsd, b.reviewCount, b.pendingApprovals, b.createdAt, b.updatedAt, b.completedAt, version,
          );
          if (old?.status !== b.status) {
            if (old) this.count(b.agentId, old.status, -1);
            this.count(b.agentId, b.status, 1);
            touched.add(`${b.agentId}\u0000${b.status}`);
            if (old) touched.add(`${b.agentId}\u0000${old.status}`);
          }
          cases.set(b.id, b);
        } else if (r.kind === "approval") {
          const a = body as ApprovalBody;
          version++;
          this.sql.exec("INSERT OR REPLACE INTO approval_index VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)", a.id, a.caseId, a.agentId, a.groupId, a.level, a.target, a.status, a.requestedAt, version);
          approvals.push(a);
        } else if (r.kind === "audit") {
          const a = body as CaseAuditBody;
          // The case's own chain must continue where it left off here.
          if (a.caseSeq !== caseAuditSeq + 1) throw new Error(`case audit gap: ${caseId} expected ${caseAuditSeq + 1} got ${a.caseSeq}`);
          const { caseHash, ...link } = a;
          if (sha256(caseAuditHash + canonical(link)) !== caseHash) throw new Error(`case audit hash mismatch at ${caseId}#${a.caseSeq}`);
          caseAuditSeq = a.caseSeq;
          caseAuditHash = caseHash;
          this.appendAudit(a);
        } else if (r.kind === "deleted") {
          const d = body as { id: string; agentId: string };
          const old = this.sql.exec<{ status: string; deleted: number }>("SELECT status, deleted FROM case_index WHERE id = ?", d.id).toArray()[0];
          version++;
          if (old && !old.deleted) { this.count(d.agentId, old.status, -1); touched.add(`${d.agentId}\u0000${old.status}`); }
          this.sql.exec(
            `INSERT INTO case_index (id, agent_id, agent_slug, environment, status, assignee_ids, source, cost_micro_usd, review_count, pending_approvals, created_at, updated_at, version, deleted)
             VALUES (?, ?, '', 'production', 'cancelled', '[]', 'api', 0, 0, 0, 0, 0, ?, 1)
             ON CONFLICT (id) DO UPDATE SET deleted = 1, title = NULL, assignee_ids = '[]', version = excluded.version`,
            d.id, d.agentId, version,
          );
          this.sql.exec("DELETE FROM approval_index WHERE case_id = ?", d.id);
          cases.delete(d.id);
          deletes.push(d);
        }
        applied = r.seq;
        this.applied.rows++;
      }
      this.sql.exec("INSERT OR REPLACE INTO case_cursor VALUES (?, ?, ?, ?)", caseId, applied, caseAuditSeq, caseAuditHash);
      this.sql.exec("UPDATE state SET version = ? WHERE id = 1", version);
    });
    if (version > from) this.broadcast(from, version, [...cases.values()], approvals, deletes, touched);
    if (this.faults.ackLoss && Math.random() < this.faults.ackLoss) throw new Error("injected: applied, ack lost");
    return { appliedThrough: applied };
  }

  private count(agentId: string, status: string, delta: number) {
    this.sql.exec("INSERT INTO case_counts VALUES (?, ?, ?) ON CONFLICT (agent_id, status) DO UPDATE SET n = n + excluded.n", agentId, status, delta);
  }

  // hash_n = SHA-256(hash_{n-1} || JCS(event_n)), as in docs/design/02.
  // appended_at never goes backwards, so a UTC day is one seq range.
  private appendAudit(e: OrgAuditInput) {
    const st = this.state();
    const seq = st.audit_seq + 1;
    const appendedAt = Math.max(Date.now(), st.audit_at);
    const row: AuditRow = {
      seq, id: e.id, appended_at: appendedAt, occurred_at: e.occurredAt, actor_type: e.actorType, actor_id: e.actorId,
      action: e.action, target_type: e.targetType, target_id: e.targetId, case_id: e.caseId ?? null,
      case_seq: e.caseSeq ?? null, case_hash: e.caseHash ?? null, data: JSON.stringify(e.data ?? {}), prev_hash: st.audit_hash, hash: "",
    };
    row.hash = sha256(st.audit_hash + canonical(auditBody(row, st.org_id)));
    this.sql.exec("INSERT INTO audit_events VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", row.seq, row.id, row.appended_at, row.occurred_at, row.actor_type, row.actor_id, row.action, row.target_type, row.target_id, row.case_id, row.case_seq, row.case_hash, row.data, row.prev_hash, row.hash);
    this.sql.exec("UPDATE state SET audit_seq = ?, audit_hash = ?, audit_at = ? WHERE id = 1", seq, row.hash, appendedAt);
  }

  // ---------- live sync ----------

  async fetch(request: Request) {
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") return new Response("expected a websocket", { status: 426 });
    const user = request.headers.get("x-user") ?? "";
    if (!this.vis(user)) return new Response("forbidden", { status: 403 });
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server, [user]);
    server.serializeAttachment({ u: user, ready: false, cursor: 0 } satisfies Attach);
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer) {
    const msg = JSON.parse(typeof message === "string" ? message : new TextDecoder().decode(message)) as { t: string; [k: string]: unknown };
    if (msg.t === "hello") return this.hello(ws, msg as unknown as Hello);
    if (msg.t === "page") return this.page(ws, msg as unknown as Page);
    if (msg.t === "ping") ws.send(JSON.stringify({ t: "pong", id: msg.id }));
  }

  async webSocketClose(ws: WebSocket, code: number) {
    this.lastTo.delete(ws);
    try { ws.close(code === 1005 ? 1000 : code, "bye"); } catch { /* already closed */ }
  }

  private frame(rows: IndexRow[], format: "rows" | "cols") {
    return format === "cols"
      ? JSON.stringify({ t: "rows", cols: COLS, case: rows.map((r) => wireCols(fromRow(r))) })
      : JSON.stringify({ t: "rows", case: rows.map((r) => wire(fromRow(r))) });
  }

  private async hello(ws: WebSocket, msg: Hello) {
    const att = ws.deserializeAttachment() as Attach;
    const v = this.vis(att.u);
    if (!v) return ws.close(4403, "access");
    att.ready = false;
    ws.serializeAttachment(att);
    this.lastTo.delete(ws);
    const st = this.state();
    const format = msg.format === "cols" ? "cols" : "rows";
    const chunk = Math.min(Math.max(Number(msg.chunk ?? 500), 50), 5000);
    const visible = v.all ? "" : " AND agent_id IN (SELECT value FROM json_each(?))";
    const visArgs = v.all ? [] : [JSON.stringify([...v.agents])];
    const full = msg.epoch !== st.epoch || !msg.cursor;
    let from = full ? st.version : Number(msg.cursor);
    let rows = 0;
    let frames = 0;
    if (full) {
      ws.send(JSON.stringify({ t: "reset", epoch: st.epoch }));
      const since = msg.windowDays ? Date.now() - Number(msg.windowDays) * 86_400_000 : null;
      // Frames of `chunk` rows, yielding between frames so deliveries and
      // other sockets are served while a large snapshot streams. Rows that
      // change meanwhile arrive again in the catch-up below.
      let buf: IndexRow[] = [];
      const flush = async (all: boolean) => {
        while (buf.length >= chunk || (all && buf.length)) {
          ws.send(this.frame(buf.splice(0, chunk), format));
          frames++;
          await yieldTurn();
        }
      };
      const take = (page: IndexRow[]) => { buf.push(...page); rows += page.length; };
      if (v.all && since === null) {
        // Everything: one pass in rowid order.
        for (let after = 0; ;) {
          const page = this.sql.exec<IndexRow & { rid: number }>("SELECT rowid AS rid, * FROM case_index WHERE deleted = 0 AND rowid > ? ORDER BY rowid LIMIT ?", after, chunk).toArray();
          take(page);
          await flush(false);
          if (page.length < chunk) break;
          after = page[page.length - 1]!.rid;
        }
      } else {
        // A member's agents, or a window: newest first through
        // (agent_id, updated_at) or (updated_at), keyset by (updated_at, rowid).
        for (const agent of v.all ? [null] : [...v.agents]) {
          for (let at = Number.MAX_SAFE_INTEGER, rid = Number.MAX_SAFE_INTEGER; ;) {
            const page = this.sql.exec<IndexRow & { rid: number }>(
              `SELECT rowid AS rid, * FROM case_index WHERE ${agent ? "agent_id = ? AND " : ""}updated_at >= ? AND (updated_at, rowid) < (?, ?) AND deleted = 0 ORDER BY updated_at DESC, rowid DESC LIMIT ?`,
              ...(agent ? [agent] : []), since ?? 0, at, rid, chunk,
            ).toArray();
            take(page);
            await flush(false);
            if (page.length < chunk) break;
            at = page[page.length - 1]!.updated_at;
            rid = page[page.length - 1]!.rid;
          }
        }
        // Open cases older than the window, through the partial index.
        if (since !== null)
          take(this.sql.exec<IndexRow>(`SELECT * FROM case_index WHERE status IN ${OPEN_SQL} AND updated_at < ? AND deleted = 0`, since).toArray().filter((r) => this.sees(v, r.agent_id)));
      }
      await flush(true);
      const pending = this.sql.exec<ApprovalBody & { case_id: string; agent_id: string }>(`SELECT id, case_id AS caseId, agent_id AS agentId, group_id AS groupId, level, target, status, requested_at AS requestedAt FROM approval_index WHERE status = 'pending'${visible}`, ...visArgs).toArray();
      if (pending.length) { ws.send(JSON.stringify({ t: "rows", approval: pending })); frames++; }
    }
    // Catch-up: everything after `from`, then ready, with no await between,
    // so nothing committed in between is missed.
    const changed = this.sql.exec<IndexRow>(`SELECT * FROM case_index WHERE version > ?${visible} ORDER BY version`, from, ...visArgs).toArray();
    for (let i = 0; i < changed.length; i += chunk) {
      const part = changed.slice(i, i + chunk);
      const live = part.filter((r) => !r.deleted);
      const gone = part.filter((r) => r.deleted).map((r) => r.id);
      ws.send(JSON.stringify({ t: "rows", case: live.map((r) => wire(fromRow(r))), deletes: { case: gone } }));
      frames++;
      rows += part.length;
    }
    const approvals = this.sql.exec(`SELECT id, case_id AS caseId, agent_id AS agentId, group_id AS groupId, level, target, status, requested_at AS requestedAt FROM approval_index WHERE version > ?${visible}`, from, ...visArgs).toArray();
    if (approvals.length) { ws.send(JSON.stringify({ t: "rows", approval: approvals })); frames++; }
    const end = this.state().version;
    const counts = this.sql.exec<{ agent_id: string; status: string; n: number }>(`SELECT agent_id, status, n FROM case_counts WHERE n > 0${visible}`, ...visArgs).toArray().map((r) => [r.agent_id, r.status, r.n]);
    att.ready = true;
    att.cursor = end;
    ws.serializeAttachment(att);
    this.lastTo.set(ws, end);
    from = end;
    ws.send(JSON.stringify({ t: "ready", epoch: st.epoch, cursor: end, groups: v.groups, role: v.role, counts, rows, frames }));
  }

  // Older rows on demand, newest first: { before: [updatedAt, id] }.
  private page(ws: WebSocket, msg: Page) {
    const att = ws.deserializeAttachment() as Attach;
    const v = this.vis(att.u);
    if (!v) return ws.close(4403, "access");
    const limit = Math.min(Number(msg.limit ?? 500), 2000);
    const [beforeAt, beforeId] = msg.before ?? [Number.MAX_SAFE_INTEGER, ""];
    const where = ["deleted = 0", "(updated_at < ? OR (updated_at = ? AND id < ?))"];
    const args: SqlStorageValue[] = [beforeAt, beforeAt, beforeId];
    if (msg.agentId) {
      if (!this.sees(v, msg.agentId)) return ws.send(JSON.stringify({ t: "page", id: msg.id, case: [], next: null }));
      where.push("agent_id = ?");
      args.push(msg.agentId);
    } else if (!v.all) {
      where.push("agent_id IN (SELECT value FROM json_each(?))");
      args.push(JSON.stringify([...v.agents]));
    }
    const rows = this.sql.exec<IndexRow>(`SELECT * FROM case_index WHERE ${where.join(" AND ")} ORDER BY updated_at DESC, id DESC LIMIT ?`, ...args, limit).toArray();
    const last = rows[rows.length - 1];
    ws.send(JSON.stringify({ t: "page", id: msg.id, case: rows.map((r) => wire(fromRow(r))), next: rows.length === limit && last ? [last.updated_at, last.id] : null }));
  }

  private broadcast(from: number, to: number, cases: IndexBody[], approvals: ApprovalBody[], deletes: Array<{ id: string; agentId: string }>, touched: Set<string>) {
    const counts = [...touched].map((k) => {
      const [agentId, status] = k.split("\u0000") as [string, string];
      return [agentId, status, this.sql.exec<{ n: number }>("SELECT n FROM case_counts WHERE agent_id = ? AND status = ?", agentId, status).toArray()[0]?.n ?? 0] as const;
    });
    const bodies = new Map<string, Record<string, unknown> | null>();
    for (const ws of this.ctx.getWebSockets()) {
      const att = ws.deserializeAttachment() as Attach | null;
      if (!att?.ready) continue;
      const v = this.vis(att.u);
      if (!v) { ws.close(4403, "access"); continue; }
      const key = v.all ? "*" : att.u;
      let body = bodies.get(key);
      if (body === undefined) {
        const c = cases.filter((r) => this.sees(v, r.agentId));
        const a = approvals.filter((r) => this.sees(v, r.agentId));
        const d = deletes.filter((r) => this.sees(v, r.agentId)).map((r) => r.id);
        const n = counts.filter(([agentId]) => this.sees(v, agentId));
        body = c.length || a.length || d.length ? { upserts: { case: c.map(wire), approval: a }, deletes: { case: d }, counts: n } : null;
        bodies.set(key, body);
      }
      if (!body) continue;
      const prev = this.lastTo.get(ws) ?? att.cursor;
      ws.send(JSON.stringify({ t: "changes", from: prev, to, ...body }));
      this.lastTo.set(ws, to);
    }
  }

  // ---------- audit ----------

  async auditEvents(afterSeq: number, limit: number) {
    const st = this.state();
    return this.sql.exec<AuditRow>("SELECT * FROM audit_events WHERE seq > ? ORDER BY seq LIMIT ?", afterSeq, limit).toArray().map((r) => ({ ...auditBody(r, st.org_id), prevHash: r.prev_hash, hash: r.hash }));
  }

  async auditBatch(day: string, keyId: string, privateJwk: JsonWebKey) {
    const st = this.state();
    const start = Date.parse(`${day}T00:00:00.000Z`);
    const end = start + 86_400_000;
    const prefix = `audit/${st.org_id}/${day.replaceAll("-", "/")}`;
    const existing = await this.env.AUDIT.head(`${prefix}/manifest.json`);
    if (existing) return { written: false, reason: "exists" };
    const events = this.sql.exec<AuditRow>("SELECT * FROM audit_events WHERE appended_at >= ? AND appended_at < ? ORDER BY seq", start, end).toArray();
    const before = this.sql.exec<{ seq: number; hash: string }>("SELECT seq, hash FROM audit_events WHERE appended_at < ? ORDER BY seq DESC LIMIT 1", start).toArray()[0];
    const lines = events.map((r) => canonical({ ...auditBody(r, st.org_id), prevHash: r.prev_hash, hash: r.hash }));
    const ndjson = lines.length ? `${lines.join("\n")}\n` : "";
    const last = events[events.length - 1];
    const manifest = {
      v: 1, organizationId: st.org_id, day,
      firstSeq: events[0]?.seq ?? null, lastSeq: last?.seq ?? before?.seq ?? 0, count: events.length,
      prevHash: events[0]?.prev_hash ?? before?.hash ?? ZERO_HASH, headHash: last?.hash ?? before?.hash ?? ZERO_HASH,
      eventsSha256: lines.length ? sha256(ndjson) : null, signedAt: new Date().toISOString(), keyId,
    };
    const key = await crypto.subtle.importKey("jwk", privateJwk, { name: "Ed25519" }, false, ["sign"]);
    const signature = new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, key, new TextEncoder().encode(canonical(manifest))));
    const signed = { ...manifest, signature: btoa(String.fromCharCode(...signature)) };
    await this.env.AUDIT.put(`${prefix}/events.ndjson`, ndjson);
    await this.env.AUDIT.put(`${prefix}/manifest.json`, JSON.stringify(signed));
    return { written: true, manifest: signed, bytes: ndjson.length };
  }

  // ---------- spike-only helpers ----------

  async seedIndex(o: { n: number; seed: number; now: number; days: number; agents: Array<{ id: string; slug: string }>; users: string[]; groups: string[]; title?: number }) {
    const rnd = mulberry32(o.seed);
    const pick = <T,>(xs: T[]) => xs[Math.floor(rnd() * xs.length)]!;
    const counts = new Map<string, number>();
    let version = this.state().version;
    this.ctx.storage.transactionSync(() => {
      for (let i = 0; i < o.n; i++) {
        const agent = pick(o.agents);
        const createdAt = o.now - Math.floor(rnd() * o.days * 86_400_000);
        const ageDays = (o.now - createdAt) / 86_400_000;
        const x = rnd();
        // Recent cases are often still open; older ones mostly closed.
        const status = ageDays < 3
          ? x < 0.2 ? "running" : x < 0.3 ? "waiting" : x < 0.35 ? "queued" : x < 0.9 ? "completed" : "failed"
          : x < 0.01 ? "waiting" : x < 0.015 ? "halted" : x < 0.9 ? "completed" : x < 0.98 ? "failed" : "cancelled";
        const updatedAt = Math.min(o.now, createdAt + Math.floor(rnd() * 2 * 86_400_000));
        const terminal = status === "completed" || status === "failed" || status === "cancelled";
        const id = `case_s${o.seed}_${i.toString(36).padStart(6, "0")}`;
        version++;
        this.sql.exec(
          `INSERT INTO case_index (id, agent_id, agent_slug, environment, branch, status, halt_reason, waiting_on_group_id, assignee_ids, source, title, cost_micro_usd, review_count, pending_approvals, created_at, updated_at, completed_at, version)
           VALUES (?, ?, ?, 'production', NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          id, agent.id, agent.slug, status, status === "halted" ? "credit_exhausted" : null,
          status === "waiting" ? pick(o.groups) : null,
          rnd() < 0.3 ? JSON.stringify([pick(o.users)]) : "[]",
          rnd() < 0.7 ? "api" : "app",
          `Invoice INV-${100000 + i} from Vendor ${i % 997}`.padEnd(o.title ?? 40, " ").slice(0, o.title ?? 40).trimEnd(),
          Math.floor(rnd() * 500_000), status === "waiting" ? Math.floor(rnd() * 5) : 0, status === "waiting" ? 1 : 0,
          createdAt, updatedAt, terminal ? updatedAt : null, version,
        );
        const k = `${agent.id}\u0000${status}`;
        counts.set(k, (counts.get(k) ?? 0) + 1);
      }
      for (const [k, n] of counts) {
        const [agentId, status] = k.split("\u0000") as [string, string];
        this.count(agentId, status, n);
      }
      this.sql.exec("UPDATE state SET version = ? WHERE id = 1", version);
    });
    return { version, bytes: this.ctx.storage.sql.databaseSize };
  }

  // Times the org object alone: n outbox deliveries (a new case's audit link
  // and list row), built first, then applied back to back in one call.
  prepared: Array<[string, OutboxRow[]]> = [];
  async prepareApplyBench(n: number, prefix: string, agents: string[]) {
    const now = Date.now();
    this.prepared = Array.from({ length: n }, (_, i) => {
      const caseId = `${prefix}_${i}`;
      const agentId = agents[i % agents.length]!;
      const link = { id: `aud_${prefix}_${i}`, caseId, caseSeq: 1, occurredAt: now, actorType: "person" as const, actorId: "user_0001", action: "case.created", targetType: "case", targetId: caseId, data: { agentId } };
      const index: IndexBody = { id: caseId, agentId, agentSlug: agentId, environment: "production", branch: null, status: "queued", haltReason: null, waitingOnGroupId: null, assigneeIds: [], source: "api", title: `Invoice ${i}`, costMicroUsd: 0, createdAt: now, updatedAt: now, completedAt: null, reviewCount: 0, pendingApprovals: 0 };
      return [caseId, [
        { seq: 1, kind: "audit", body: JSON.stringify({ ...link, caseHash: sha256(ZERO_HASH + canonical(link)) }) },
        { seq: 2, kind: "index", body: JSON.stringify(index) },
      ]];
    });
    return { prepared: n };
  }

  async runApplyBench() {
    for (const [caseId, rows] of this.prepared) await this.applyCase(caseId, rows);
    const n = this.prepared.length;
    this.prepared = [];
    return { applied: n, bytes: this.ctx.storage.sql.databaseSize };
  }

  async seedAudit(o: { n: number; dataBytes: number }) {
    this.ctx.storage.transactionSync(() => {
      for (let i = 0; i < o.n; i++)
        this.appendAudit({ id: `aud_seed_${i}`, occurredAt: Date.now(), actorType: "person", actorId: "user_0001", action: "answer.edited", targetType: "case", targetId: `case_s1_${i}`, caseId: `case_s1_${i}`, caseSeq: 1, caseHash: ZERO_HASH, data: { field: "x".repeat(o.dataBytes) } });
    });
    return { bytes: this.ctx.storage.sql.databaseSize };
  }

  async stats() {
    const n = (t: string, w = "") => this.sql.exec<{ n: number }>(`SELECT count(*) AS n FROM ${t}${w}`).one().n;
    const st = this.state();
    return {
      bytes: this.ctx.storage.sql.databaseSize, version: st.version, auditSeq: st.audit_seq, auditHash: st.audit_hash,
      cases: n("case_index", " WHERE deleted = 0"), tombstones: n("case_index", " WHERE deleted = 1"),
      approvals: n("approval_index"), audit: n("audit_events"), sockets: this.ctx.getWebSockets().length,
      applied: this.applied,
    };
  }

  async setFaults(f: { drop: number; ackLoss: number }) {
    this.faults = f;
  }

  async wipe() {
    const bytes = this.ctx.storage.sql.databaseSize;
    await this.ctx.storage.deleteAll();
    return { bytesBefore: bytes, bytesAfter: this.ctx.storage.sql.databaseSize };
  }

  async ping() {
    return 1;
  }
}

type Hello = { t: "hello"; epoch?: string; cursor?: number; windowDays?: number; format?: "rows" | "cols"; chunk?: number };
type Page = { t: "page"; id?: string; before?: [number, string]; limit?: number; agentId?: string };
