import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import WebSocket from "ws";

export const BASE = process.env.BASE ?? "http://localhost:8799";
export const WS_BASE = BASE.replace(/^http/, "ws");

export const now = () => performance.now();

export async function call(method, path, body, headers = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: { "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}
export const post = (path, body, headers) => call("POST", path, body, headers);
export const get = (path, headers) => call("GET", path, undefined, headers);

export function pct(xs, p) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)];
}
export const summary = (xs) => ({
  n: xs.length,
  p50: round(pct(xs, 50)),
  p95: round(pct(xs, 95)),
  max: round(xs.length ? Math.max(...xs) : null),
  mean: round(xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null),
});
export const round = (x) => (x === null || x === undefined ? x : Math.round(x * 10) / 10);

// A realistic org: 2,000 members, 50 groups, 200 agents. Every member is in
// one or two groups; each agent has two operator groups and one viewer group.
export function orgDefinition(orgId, { members = 2000, groups = 50, agents = 200 } = {}) {
  const users = Array.from({ length: members }, (_, i) => `user_${String(i).padStart(4, "0")}`);
  const groupIds = Array.from({ length: groups }, (_, i) => `grp_${String(i).padStart(2, "0")}`);
  const groupMembers = new Map(groupIds.map((g) => [g, []]));
  users.forEach((u, i) => {
    if (i < 3) return;
    groupMembers.get(groupIds[i % groups]).push(u);
    if (i % 3 === 0) groupMembers.get(groupIds[(i * 7) % groups]).push(u);
  });
  const agentList = Array.from({ length: agents }, (_, i) => ({ id: `agt_${String(i).padStart(3, "0")}`, slug: `agent-${i}`, deploymentId: `dep_${i}` }));
  const grants = [];
  agentList.forEach((a, i) => {
    grants.push({ agentId: a.id, groupId: groupIds[i % groups], level: "operator" });
    grants.push({ agentId: a.id, groupId: groupIds[(i + 17) % groups], level: "operator" });
    grants.push({ agentId: a.id, groupId: groupIds[(i + 31) % groups], level: "viewer" });
  });
  return {
    orgId,
    members: users.map((u, i) => ({ userId: u, role: i === 0 ? "owner" : i < 3 ? "admin" : "member" })),
    groups: groupIds.map((g) => ({ id: g, slug: g, members: groupMembers.get(g) })),
    agents: agentList,
    grants,
  };
}

// A member who sees some agents: user_0010 is in grp_10 (and grp_20).
export const MEMBER = "user_0010";
export const OWNER = "user_0000";

export class SyncClient {
  constructor(org, user, { compress = false } = {}) {
    this.org = org;
    this.user = user;
    this.compress = compress;
    this.cases = new Map();
    this.approvals = new Map();
    this.cursor = 0;
    this.epoch = undefined;
    this.listeners = new Set();
    this.payloadBytes = 0;
    this.frames = 0;
  }
  connect(hello = {}) {
    return new Promise((resolve, reject) => {
      const t0 = now();
      this.payloadBytes = 0;
      this.frames = 0;
      const ws = new WebSocket(`${WS_BASE}/v1/orgs/${this.org}/sync`, { headers: { "x-user": this.user }, perMessageDeflate: this.compress });
      this.ws = ws;
      let opened = 0;
      ws.on("open", () => {
        opened = now();
        ws.send(JSON.stringify({ t: "hello", epoch: this.epoch, cursor: this.cursor, ...hello }));
      });
      ws.on("error", reject);
      ws.on("close", (code) => { this.closed = code; });
      ws.on("message", (data) => {
        const at = now();
        this.payloadBytes += data.length;
        this.frames++;
        const msg = JSON.parse(data.toString());
        this.apply(msg);
        for (const l of this.listeners) l(msg, at);
        if (msg.t === "ready") {
          this.counts = msg.counts;
          resolve({
            ms: at - t0,
            openMs: opened - t0,
            payloadBytes: this.payloadBytes,
            wireBytes: ws._socket?.bytesRead ?? null,
            frames: this.frames,
            rows: this.cases.size,
            extensions: ws.extensions,
          });
        }
      });
    });
  }
  apply(msg) {
    if (msg.t === "reset") { this.cases.clear(); this.approvals.clear(); this.epoch = msg.epoch; }
    if (msg.t === "rows" || msg.t === "page") {
      const cases = msg.cols ? msg.case.map((r) => Object.fromEntries(msg.cols.map((c, i) => [c, r[i]]))) : (msg.case ?? []);
      for (const r of cases) this.cases.set(r.id, r);
      for (const id of msg.deletes?.case ?? []) this.cases.delete(id);
      for (const a of msg.approval ?? []) this.approvals.set(a.id, a);
    }
    if (msg.t === "ready") this.cursor = msg.cursor;
    if (msg.t === "changes") {
      if (msg.from > this.cursor) this.gap = true;
      for (const r of msg.upserts?.case ?? []) this.cases.set(r.id, r);
      for (const a of msg.upserts?.approval ?? []) this.approvals.set(a.id, a);
      for (const id of msg.deletes?.case ?? []) this.cases.delete(id);
      if (msg.revokedAgents) {
        const gone = new Set(msg.revokedAgents);
        for (const [id, r] of this.cases) if (gone.has(r.agentId)) this.cases.delete(id);
        for (const [id, a] of this.approvals) if (gone.has(a.agentId)) this.approvals.delete(id);
      }
      this.cursor = msg.to;
    }
  }
  waitFor(pred, timeoutMs = 10000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.listeners.delete(l); reject(new Error("timeout waiting for frame")); }, timeoutMs);
      const l = (msg, at) => { if (pred(msg)) { clearTimeout(timer); this.listeners.delete(l); resolve({ msg, at }); } };
      this.listeners.add(l);
    });
  }
  // Resolves once the tab's state satisfies check (now or after a frame).
  until(check, timeoutMs = 10000) {
    if (check()) return Promise.resolve({ at: now() });
    return this.waitFor(() => check(), timeoutMs);
  }
  page(req) {
    const id = String(Math.random());
    const t = now();
    const got = this.waitFor((m) => m.t === "page" && m.id === id);
    this.ws.send(JSON.stringify({ t: "page", id, ...req }));
    return got.then(({ msg, at }) => ({ ms: at - t, rows: msg.case.length, next: msg.next }));
  }
  close() { this.ws?.close(); }
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const sha256 = (t) => createHash("sha256").update(t).digest("hex");
export const ZERO_HASH = "0".repeat(64);
export const canonical = (v) => {
  if (v === null || v === undefined) return "null";
  if (typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  const e = Object.entries(v).filter(([, x]) => x !== undefined).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${e.map(([k, x]) => `${JSON.stringify(k)}:${canonical(x)}`).join(",")}}`;
};
export const caseIdFor = (org, key) => `case_${sha256(`${org}\n${key}`).slice(0, 24)}`;

// Runs fn over items with at most n in flight.
export async function pool(n, items, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    for (;;) { const i = next++; if (i >= items.length) return; out[i] = await fn(items[i], i); }
  }));
  return out;
}

// Walks the org chain from genesis and every case chain anchored in it.
export function verifyAudit(events, { from = ZERO_HASH } = {}) {
  let prev = from;
  let seq = events[0] ? events[0].seq - 1 : 0;
  const cases = new Map();
  for (const e of events) {
    const { prevHash, hash, ...body } = e;
    if (e.seq !== seq + 1) throw new Error(`org chain: seq ${e.seq} after ${seq}`);
    if (prevHash !== prev) throw new Error(`org chain: prevHash mismatch at ${e.seq}`);
    if (sha256(prev + canonical(body)) !== hash) throw new Error(`org chain: hash mismatch at ${e.seq}`);
    prev = hash; seq = e.seq;
    if (e.caseId && e.caseHash) {
      const c = cases.get(e.caseId) ?? { seq: 0, hash: ZERO_HASH };
      if (e.caseSeq !== c.seq + 1) throw new Error(`case chain ${e.caseId}: caseSeq ${e.caseSeq} after ${c.seq}`);
      const link = { id: e.id, caseId: e.caseId, caseSeq: e.caseSeq, occurredAt: e.occurredAt, actorType: e.actorType, actorId: e.actorId, action: e.action, targetType: e.targetType, targetId: e.targetId, data: e.data };
      if (sha256(c.hash + canonical(link)) !== e.caseHash) throw new Error(`case chain ${e.caseId}: hash mismatch at ${e.caseSeq}`);
      cases.set(e.caseId, { seq: e.caseSeq, hash: e.caseHash });
    }
  }
  return { events: events.length, head: prev, lastSeq: seq, cases: cases.size };
}

export async function allAuditEvents(org) {
  const out = [];
  for (;;) {
    const page = (await get(`/debug/orgs/${org}/audit-events?after=${out.length ? out[out.length - 1].seq : 0}&limit=5000`)).data;
    out.push(...page);
    if (page.length < 5000) return out;
  }
}

export function machine() {
  return { cpus: os.cpus().length, cpu: os.cpus()[0]?.model, memGiB: Math.round(os.totalmem() / 2 ** 30), node: process.version, at: new Date().toISOString() };
}

export function access(def, user) {
  const mine = def.grants.filter((g) => def.groups.find((x) => x.id === g.groupId).members.includes(user));
  return {
    visible: [...new Set(mine.map((g) => g.agentId))],
    operated: [...new Set(mine.filter((g) => g.level === "operator").map((g) => g.agentId))],
  };
}

// Seeds n list rows straight into the org's index, in chunks.
export async function seedIndex(org, def, n, { days = 180, chunk = 50_000, at = Date.now() } = {}) {
  let out;
  for (let done = 0, k = 1; done < n; done += chunk, k++) {
    out = (await post(`/debug/orgs/${org}/seed`, {
      n: Math.min(chunk, n - done), seed: k, now: at, days,
      agents: def.agents.map((a) => ({ id: a.id, slug: a.slug })),
      users: def.members.slice(0, 300).map((m) => m.userId), groups: def.groups.map((g) => g.id),
    })).data;
    if (!out || out.error) throw new Error(JSON.stringify(out));
  }
  return out;
}

export function save(name, out) {
  mkdirSync(new URL("../results/", import.meta.url), { recursive: true });
  writeFileSync(new URL(`../results/${name}.json`, import.meta.url), JSON.stringify(out, null, 2));
  console.log(JSON.stringify(out, null, 2));
}
