import { DurableObject } from "cloudflare:workers";

import {
  type Actor,
  type ApprovalBody,
  type CaseAuditBody,
  type CaseStatus,
  type Env,
  type IndexBody,
  type OutboxRow,
  ZERO_HASH,
  canonical,
  sha256,
} from "./shared.ts";

// A case's system of record. Today apps/runtime/src/case-runtime.ts already
// keeps answers, approvals, the thread and the run capture in this object's
// SQLite; here the list row, the event log, the per-case audit chain and an
// outbox to the org object live beside them, so every write commits once,
// here, together with what the org object must learn from it.
const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  org_id TEXT NOT NULL, case_id TEXT NOT NULL, agent_id TEXT NOT NULL, agent_slug TEXT NOT NULL,
  deployment_id TEXT NOT NULL, environment TEXT NOT NULL, branch TEXT, status TEXT NOT NULL,
  halt_reason TEXT, waiting_on_group_id TEXT, assignee_ids TEXT NOT NULL DEFAULT '[]',
  source TEXT NOT NULL, title TEXT, cost_micro_usd INTEGER NOT NULL DEFAULT 0,
  review_count INTEGER NOT NULL DEFAULT 0, pending_approvals INTEGER NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  completed_at INTEGER, request_hash TEXT NOT NULL, input TEXT NOT NULL, deleted_at INTEGER);
CREATE TABLE IF NOT EXISTS events (seq INTEGER PRIMARY KEY, at INTEGER NOT NULL, kind TEXT NOT NULL, actor TEXT NOT NULL, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS answers (path TEXT PRIMARY KEY, value TEXT, status TEXT NOT NULL, set_by TEXT NOT NULL, set_at INTEGER NOT NULL, version INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS answer_revisions (n INTEGER PRIMARY KEY, at INTEGER NOT NULL, by TEXT NOT NULL, diff TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS approvals (id TEXT PRIMARY KEY, level TEXT NOT NULL, target TEXT NOT NULL, grp TEXT, payload TEXT, reason TEXT, status TEXT NOT NULL, requested_at INTEGER NOT NULL, decided_by TEXT, decided_at INTEGER, note TEXT);
CREATE TABLE IF NOT EXISTS thread (seq INTEGER PRIMARY KEY, id TEXT NOT NULL, at INTEGER NOT NULL, by TEXT NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL, grp TEXT);
CREATE TABLE IF NOT EXISTS files (id TEXT PRIMARY KEY, name TEXT NOT NULL, content_type TEXT NOT NULL, size INTEGER NOT NULL, r2_key TEXT NOT NULL, created_by TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS audit (seq INTEGER PRIMARY KEY, body TEXT NOT NULL, prev_hash TEXT NOT NULL, hash TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS outbox (seq INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, body TEXT NOT NULL);
`;

type Meta = {
  org_id: string; case_id: string; agent_id: string; agent_slug: string; deployment_id: string;
  environment: string; branch: string | null; status: CaseStatus; halt_reason: string | null;
  waiting_on_group_id: string | null; assignee_ids: string; source: string; title: string | null;
  cost_micro_usd: number; review_count: number; pending_approvals: number; created_by: string;
  created_at: number; updated_at: number; completed_at: number | null; request_hash: string;
  input: string; deleted_at: number | null;
};

export type CreateInput = {
  orgId: string; caseId: string; agentId: string; agentSlug: string; deploymentId: string;
  environment: "production" | "preview"; branch: string | null; title: string | null;
  input: unknown; source: "api" | "app" | "mcp" | "schedule"; actor: Actor; requestHash: string;
};

export type Command =
  | { kind: "answer.set"; path: string; value: unknown; review?: boolean }
  | { kind: "answer.confirm"; path: string }
  | { kind: "approval.request"; id: string; level: "completion" | "field" | "tool"; target: string; group: string | null }
  | { kind: "approval.decide"; id: string; decision: "approved" | "rejected"; note?: string }
  | { kind: "status.set"; status: CaseStatus }
  | { kind: "assign"; userIds: string[] }
  | { kind: "thread.post"; text: string };

export type Result = { status: number; body: Record<string, string | number | boolean | null | string[] | object> };

const TERMINAL = new Set(["completed", "failed", "cancelled"]);

export class CaseDO extends DurableObject<Env> {
  sql: SqlStorage;
  delivering = false;
  again = false;
  armed = false;
  faults = { drop: 0 };
  deliveries = { ok: 0, failed: 0 };

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(SCHEMA);
  }

  private meta(): Meta | undefined {
    return this.sql.exec<Meta>("SELECT * FROM meta WHERE id = 1").toArray()[0];
  }

  private view(m: Meta) {
    return {
      id: m.case_id, organizationId: m.org_id, agentId: m.agent_id, status: m.status,
      waitingOnGroupId: m.waiting_on_group_id, assigneeIds: JSON.parse(m.assignee_ids) as string[],
      title: m.title, reviewCount: m.review_count, pendingApprovals: m.pending_approvals,
      createdAt: m.created_at, updatedAt: m.updated_at, completedAt: m.completed_at,
    };
  }

  private index(m: Meta): IndexBody {
    return {
      id: m.case_id, agentId: m.agent_id, agentSlug: m.agent_slug,
      environment: m.environment as IndexBody["environment"], branch: m.branch, status: m.status,
      haltReason: m.halt_reason, waitingOnGroupId: m.waiting_on_group_id,
      assigneeIds: JSON.parse(m.assignee_ids) as string[], source: m.source as IndexBody["source"],
      title: m.title, costMicroUsd: m.cost_micro_usd, createdAt: m.created_at, updatedAt: m.updated_at,
      completedAt: m.completed_at, reviewCount: m.review_count, pendingApprovals: m.pending_approvals,
    };
  }

  private enqueue(kind: OutboxRow["kind"], body: unknown) {
    this.sql.exec("INSERT INTO outbox (kind, body) VALUES (?, ?)", kind, JSON.stringify(body));
  }

  private event(at: number, kind: string, actor: Actor, data: unknown) {
    this.sql.exec(
      "INSERT INTO events (at, kind, actor, data) VALUES (?, ?, ?, ?)",
      at, kind, `${actor.type}:${actor.id}`, JSON.stringify(data),
    );
  }

  // The case's own chain: hash_n = SHA-256(hash_{n-1} || JCS(event_n)). The
  // org object appends each link to the org chain in delivery order and
  // checks caseSeq is the next one for this case.
  private audit(m: Pick<Meta, "case_id">, at: number, actor: Actor, action: string, targetType: string | null, targetId: string | null, data: Record<string, unknown>) {
    const last = this.sql.exec<{ seq: number; hash: string }>("SELECT seq, hash FROM audit ORDER BY seq DESC LIMIT 1").toArray()[0];
    const caseSeq = (last?.seq ?? 0) + 1;
    const prev = last?.hash ?? ZERO_HASH;
    const link = {
      id: `aud_${crypto.randomUUID().replaceAll("-", "").slice(0, 20)}`,
      caseId: m.case_id, caseSeq, occurredAt: at, actorType: actor.type, actorId: actor.id,
      action, targetType, targetId, data,
    };
    const hash = sha256(prev + canonical(link));
    this.sql.exec("INSERT INTO audit (seq, body, prev_hash, hash) VALUES (?, ?, ?, ?)", caseSeq, canonical(link), prev, hash);
    const body: CaseAuditBody = { ...link, caseHash: hash };
    this.enqueue("audit", body);
  }

  // The alarm is the backstop for a delivery that fails or an object that is
  // evicted before delivering. It is set in the same synchronous block as the
  // outbox write, so it lands in the same coalesced write.
  private arm() {
    if (this.armed) return;
    this.armed = true;
    void this.ctx.storage.setAlarm(Date.now() + 10_000);
  }

  async create(input: CreateInput): Promise<Result> {
    const found = this.meta();
    if (found) {
      if (found.deleted_at) return { status: 410, body: { error: "case_deleted" } };
      if (found.request_hash !== input.requestHash)
        return { status: 422, body: { error: "idempotency_key_reused" } };
      return { status: 200, body: { ...this.view(found), replayed: true } };
    }
    const now = Date.now();
    this.ctx.storage.transactionSync(() => {
      this.sql.exec(
        `INSERT INTO meta (id, org_id, case_id, agent_id, agent_slug, deployment_id, environment, branch, status, source, title, created_by, created_at, updated_at, request_hash, input)
         VALUES (1, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?, ?, ?, ?)`,
        input.orgId, input.caseId, input.agentId, input.agentSlug, input.deploymentId, input.environment,
        input.branch, input.source, input.title, `${input.actor.type}:${input.actor.id}`, now, now,
        input.requestHash, JSON.stringify(input.input ?? null),
      );
      const m = this.meta()!;
      this.event(now, "case.created", input.actor, { agentId: input.agentId, deploymentId: input.deploymentId });
      this.audit(m, now, input.actor, "case.created", "case", input.caseId, { agentId: input.agentId });
      this.enqueue("index", this.index(m));
    });
    this.arm();
    void this.deliver();
    return { status: 201, body: this.view(this.meta()!) };
  }

  async agentId(): Promise<string | null> {
    const m = this.meta();
    return m && !m.deleted_at ? m.agent_id : null;
  }

  async read() {
    const m = this.meta();
    if (!m || m.deleted_at) return null;
    return {
      ...this.view(m),
      approvals: this.sql.exec("SELECT * FROM approvals ORDER BY requested_at").toArray(),
      answers: this.sql.exec("SELECT count(*) AS n FROM answers").one().n,
      events: this.sql.exec("SELECT count(*) AS n FROM events").one().n,
    };
  }

  async command(actor: Actor, cmd: Command): Promise<Result> {
    const m0 = this.meta();
    if (!m0 || m0.deleted_at) return { status: 404, body: { error: "no_such_case" } };
    let result: Result = { status: 200, body: { ok: true } };
    let enqueued = false;
    this.ctx.storage.transactionSync(() => {
      const now = Math.max(Date.now(), m0.updated_at);
      const m = { ...m0 };
      let indexChanged = false;
      switch (cmd.kind) {
        case "answer.set": {
          const cur = this.sql.exec<{ status: string; version: number }>("SELECT status, version FROM answers WHERE path = ?", cmd.path).toArray()[0];
          // The agent never overwrites what a person entered or confirmed.
          if (actor.type === "agent" && cur && (cur.status === "human" || cur.status === "confirmed")) {
            result = { status: 409, body: { error: "answer_held_by_person", path: cmd.path } };
            return;
          }
          const status = actor.type === "person" ? "human" : cmd.review ? "needs_review" : "agent";
          this.sql.exec(
            `INSERT INTO answers (path, value, status, set_by, set_at, version) VALUES (?, ?, ?, ?, ?, 1)
             ON CONFLICT (path) DO UPDATE SET value = excluded.value, status = excluded.status, set_by = excluded.set_by, set_at = excluded.set_at, version = answers.version + 1`,
            cmd.path, JSON.stringify(cmd.value), status, `${actor.type}:${actor.id}`, now,
          );
          this.event(now, "answer.set", actor, { path: cmd.path });
          if (actor.type === "person") this.audit(m, now, actor, "answer.edited", "case", m.case_id, { field: cmd.path });
          break;
        }
        case "answer.confirm": {
          const changed = this.sql.exec("UPDATE answers SET status = 'confirmed', set_by = ?, set_at = ? WHERE path = ? AND status = 'needs_review'", `${actor.type}:${actor.id}`, now, cmd.path).rowsWritten;
          if (!changed) { result = { status: 409, body: { error: "not_in_review" } }; return; }
          this.event(now, "answer.confirmed", actor, { path: cmd.path });
          this.audit(m, now, actor, "answer.confirmed", "case", m.case_id, { field: cmd.path });
          break;
        }
        case "approval.request": {
          this.sql.exec(
            "INSERT INTO approvals (id, level, target, grp, status, requested_at) VALUES (?, ?, ?, ?, 'pending', ?)",
            cmd.id, cmd.level, cmd.target, cmd.group, now,
          );
          m.status = "waiting"; m.waiting_on_group_id = cmd.group; m.pending_approvals += 1;
          indexChanged = true;
          const a: ApprovalBody = { id: cmd.id, caseId: m.case_id, agentId: m.agent_id, groupId: cmd.group, level: cmd.level, target: cmd.target, status: "pending", requestedAt: now };
          this.enqueue("approval", a);
          this.event(now, "approval.requested", actor, { id: cmd.id, level: cmd.level, target: cmd.target });
          this.audit(m, now, actor, "approval.requested", "approval", cmd.id, { level: cmd.level, target: cmd.target, group: cmd.group });
          break;
        }
        case "approval.decide": {
          const a = this.sql.exec<{ level: ApprovalBody["level"]; target: string; grp: string | null; requested_at: number }>("SELECT level, target, grp, requested_at FROM approvals WHERE id = ? AND status = 'pending'", cmd.id).toArray()[0];
          if (!a) { result = { status: 409, body: { error: "approval_not_pending" } }; return; }
          this.sql.exec("UPDATE approvals SET status = ?, decided_by = ?, decided_at = ?, note = ? WHERE id = ?", cmd.decision, actor.id, now, cmd.note ?? null, cmd.id);
          m.pending_approvals -= 1;
          if (m.pending_approvals === 0) { m.status = "running"; m.waiting_on_group_id = null; }
          indexChanged = true;
          this.enqueue("approval", { id: cmd.id, caseId: m.case_id, agentId: m.agent_id, groupId: a.grp, level: a.level, target: a.target, status: cmd.decision, requestedAt: a.requested_at } satisfies ApprovalBody);
          this.event(now, "approval.decided", actor, { id: cmd.id, decision: cmd.decision });
          this.audit(m, now, actor, "approval.decided", "approval", cmd.id, { decision: cmd.decision });
          break;
        }
        case "status.set": {
          m.status = cmd.status;
          m.completed_at = TERMINAL.has(cmd.status) ? now : null;
          if (cmd.status !== "waiting") m.waiting_on_group_id = null;
          indexChanged = true;
          this.event(now, "status.changed", actor, { status: cmd.status });
          this.audit(m, now, actor, "case.status.changed", "case", m.case_id, { status: cmd.status });
          break;
        }
        case "assign": {
          m.assignee_ids = JSON.stringify(cmd.userIds);
          indexChanged = true;
          this.event(now, "case.assigned", actor, { userIds: cmd.userIds });
          this.audit(m, now, actor, "case.assigned", "case", m.case_id, { userIds: cmd.userIds });
          break;
        }
        case "thread.post": {
          this.sql.exec("INSERT INTO thread (id, at, by, kind, text) VALUES (?, ?, ?, 'message', ?)", crypto.randomUUID(), now, `${actor.type}:${actor.id}`, cmd.text);
          this.event(now, "thread.posted", actor, {});
          break;
        }
      }
      if (cmd.kind === "answer.set" || cmd.kind === "answer.confirm") {
        const reviewCount = this.sql.exec<{ n: number }>("SELECT count(*) AS n FROM answers WHERE status = 'needs_review'").one().n;
        if (reviewCount !== m.review_count) { m.review_count = reviewCount; indexChanged = true; }
      }
      if (indexChanged) {
        m.updated_at = now;
        this.sql.exec(
          "UPDATE meta SET status = ?, waiting_on_group_id = ?, assignee_ids = ?, review_count = ?, pending_approvals = ?, completed_at = ?, updated_at = ? WHERE id = 1",
          m.status, m.waiting_on_group_id, m.assignee_ids, m.review_count, m.pending_approvals, m.completed_at, now,
        );
        this.enqueue("index", this.index(m));
      }
      enqueued = this.sql.exec<{ n: number }>("SELECT count(*) AS n FROM outbox").one().n > 0;
      result = { status: 200, body: { ok: true, at: now, indexChanged } };
    });
    if (enqueued) {
      this.arm();
      void this.deliver();
    }
    return result;
  }

  // A runtime event (model turn, tool call) from the harness in this same
  // object: commits here and nowhere else unless it is audited.
  async runtime(kind: string, bytes: number, sideEffects = false): Promise<Result> {
    const m = this.meta();
    if (!m || m.deleted_at) return { status: 404, body: { error: "no_such_case" } };
    const now = Date.now();
    this.ctx.storage.transactionSync(() => {
      this.event(now, kind, { type: "agent", id: m.deployment_id }, { pad: "x".repeat(bytes) });
      if (sideEffects) this.audit(m, now, { type: "agent", id: m.deployment_id }, "tool.call.started", "tool", kind, {});
    });
    if (sideEffects) {
      this.arm();
      void this.deliver();
    }
    return { status: 200, body: { ok: true } };
  }

  async deliver(): Promise<void> {
    if (this.delivering) { this.again = true; return; }
    this.delivering = true;
    try {
      for (;;) {
        this.again = false;
        const rows = this.sql.exec<OutboxRow>("SELECT seq, kind, body FROM outbox ORDER BY seq LIMIT 200").toArray();
        if (!rows.length) break;
        if (this.faults.drop && Math.random() < this.faults.drop) throw new Error("injected: delivery dropped");
        const m = this.meta()!;
        const org = this.env.ORG.get(this.env.ORG.idFromName(m.org_id));
        const { appliedThrough } = await org.applyCase(m.case_id, rows);
        this.sql.exec("DELETE FROM outbox WHERE seq <= ?", appliedThrough);
        this.deliveries.ok++;
        if (appliedThrough < rows[rows.length - 1]!.seq) throw new Error(`org applied through ${appliedThrough}, gap after it`);
        if (!this.again && rows.length < 200) break;
      }
    } catch {
      this.deliveries.failed++;
      this.armed = true;
      await this.ctx.storage.setAlarm(Date.now() + 200);
    } finally {
      this.delivering = false;
    }
  }

  async alarm() {
    this.armed = false;
    await this.deliver();
    const left = this.sql.exec<{ n: number }>("SELECT count(*) AS n FROM outbox").one().n;
    if (left && !this.armed) { this.armed = true; await this.ctx.storage.setAlarm(Date.now() + 1_000); }
  }

  // Deleting a case: the org object learns first (tombstone + audit event,
  // which outlives the case in the org chain and R2), then everything here
  // goes. The org index keeps the tombstone, which is what refuses a retried
  // idempotency key (410), so nothing of the case stays in this object.
  async destroy(actor: Actor): Promise<Result> {
    const m = this.meta();
    if (!m) return { status: 404, body: { error: "no_such_case" } };
    if (m.deleted_at) return { status: 200, body: { ok: true, already: true } };
    const now = Date.now();
    this.ctx.storage.transactionSync(() => {
      this.audit(m, now, actor, "case.deleted", "case", m.case_id, {});
      this.enqueue("deleted", { id: m.case_id, agentId: m.agent_id });
    });
    await this.deliver();
    const left = this.sql.exec<{ n: number }>("SELECT count(*) AS n FROM outbox").one().n;
    if (left) return { status: 503, body: { error: "org_not_reached", retry: true } };
    const before = this.ctx.storage.sql.databaseSize;
    await this.ctx.storage.deleteAll();
    return { status: 200, body: { ok: true, bytesBefore: before, bytesAfterDeleteAll: this.ctx.storage.sql.databaseSize } };
  }

  // Spike only: fill the case to a profile and report its size.
  async seedProfile(p: { events: number; eventBytes: number; threadMessages: number; answers: number; revisions: number; revisionBytes: number; approvals: number; files: number }) {
    const m = this.meta();
    if (!m) throw new Error("create the case first");
    const pad = (n: number) => "x".repeat(Math.max(0, n));
    const before = this.ctx.storage.sql.databaseSize;
    const now = Date.now();
    this.ctx.storage.transactionSync(() => {
      for (let i = 0; i < p.events; i++) {
        const kind = i % 2 ? "tool.call" : "model.turn";
        this.event(now + i, kind, { type: "agent", id: m.deployment_id }, { i, pad: pad(p.eventBytes) });
      }
      for (let i = 0; i < p.threadMessages; i++)
        this.sql.exec("INSERT INTO thread (id, at, by, kind, text) VALUES (?, ?, ?, 'message', ?)", crypto.randomUUID(), now + i, "person:user_0001", pad(280));
      for (let i = 0; i < p.answers; i++)
        this.sql.exec("INSERT OR REPLACE INTO answers (path, value, status, set_by, set_at, version) VALUES (?, ?, 'agent', 'agent:dep', ?, 1)", `section${i % 40}.group${(i / 40) | 0}.field${i}`, JSON.stringify(pad(60)), now);
      for (let i = 0; i < p.revisions; i++)
        this.sql.exec("INSERT INTO answer_revisions (at, by, diff) VALUES (?, 'agent:dep', ?)", now + i, pad(p.revisionBytes));
      for (let i = 0; i < p.approvals; i++)
        this.sql.exec("INSERT OR REPLACE INTO approvals (id, level, target, grp, payload, status, requested_at) VALUES (?, 'field', ?, 'grp_01', ?, 'approved', ?)", `apr_seed_${i}`, `section${i}.field`, pad(200), now);
      for (let i = 0; i < p.files; i++)
        this.sql.exec("INSERT OR REPLACE INTO files (id, name, content_type, size, r2_key, created_by, created_at) VALUES (?, ?, 'application/pdf', 250000, ?, 'person:user_0001', ?)", `file_seed_${i}`, `invoice-${i}.pdf`, `files/${m.org_id}/${m.case_id}/file_seed_${i}`, now);
    });
    return { before, after: this.ctx.storage.sql.databaseSize };
  }

  async stats() {
    return {
      bytes: this.ctx.storage.sql.databaseSize,
      outbox: this.sql.exec<{ n: number }>("SELECT count(*) AS n FROM outbox").one().n,
      deliveries: this.deliveries,
      tables: Object.fromEntries(
        ["events", "answers", "answer_revisions", "approvals", "thread", "files", "audit"].map((t) => [t, this.sql.exec<{ n: number }>(`SELECT count(*) AS n FROM ${t}`).one().n]),
      ),
    };
  }

  async setFaults(f: { drop: number }) {
    this.faults = f;
  }

  async ping() {
    return 1;
  }
}
