// End-to-end checks of the spike's behaviour (not timings).
import assert from "node:assert/strict";
import { MEMBER, OWNER, SyncClient, get, orgDefinition, post, sleep } from "./lib.mjs";

const org = `org_smoke_${Date.now()}`;
const def = orgDefinition(org);
const H = (u) => ({ "x-user": u });
const log = (...a) => console.log(...a);

await post(`/debug/orgs/${org}/setup`, def);
const member = new SyncClient(org, MEMBER);
const owner = new SyncClient(org, OWNER);
await owner.connect();
await member.connect();
const memberAgents = def.grants.filter((g) => def.groups.find((x) => x.id === g.groupId).members.includes(MEMBER));
const visible = [...new Set(memberAgents.map((g) => g.agentId))];
const operated = [...new Set(memberAgents.filter((g) => g.level === "operator").map((g) => g.agentId))];
const hidden = def.agents.find((a) => !visible.includes(a.id)).id;
log("member sees", visible.length, "agents, operates", operated.length);

// 1. create with an idempotency key; a retry returns the same case.
const created = await post(`/v1/orgs/${org}/cases`, { agentId: operated[0], title: "Invoice 1" }, { ...H(MEMBER), "idempotency-key": "k1" });
assert.equal(created.status, 201, JSON.stringify(created.data));
const again = await post(`/v1/orgs/${org}/cases`, { agentId: operated[0], title: "Invoice 1" }, { ...H(MEMBER), "idempotency-key": "k1" });
assert.equal(again.status, 200);
assert.equal(again.data.id, created.data.id);
assert.equal(again.data.replayed, true);
const reused = await post(`/v1/orgs/${org}/cases`, { agentId: operated[0], title: "Other" }, { ...H(MEMBER), "idempotency-key": "k1" });
assert.equal(reused.status, 422);
const caseId = created.data.id;
await owner.until(() => owner.cases.has(caseId));
await member.until(() => member.cases.has(caseId));
log("1 create + idempotent replay + reuse refused: ok", caseId);

// 2. a member can't start a case on an agent they don't see.
const refused = await post(`/v1/orgs/${org}/cases`, { agentId: hidden, title: "nope" }, H(MEMBER));
assert.equal(refused.status, 403);
log("2 start on hidden agent refused: ok");

// 3. a case on a hidden agent reaches the owner, never the member.
const hiddenCase = await post(`/v1/orgs/${org}/cases`, { agentId: hidden, title: "Secret" }, H(OWNER));
await owner.until(() => owner.cases.has(hiddenCase.data.id));
await sleep(200);
assert.equal(member.cases.has(hiddenCase.data.id), false);
log("3 owner gets hidden-agent case, member does not: ok");

// 4. approval requested by the agent, decided by a person; inbox row + case row move.
const cmd = (u, c) => post(`/v1/orgs/${org}/cases/${caseId}/commands`, c, H(u));
let r = await post(`/v1/orgs/${org}/cases/${caseId}/runtime`, { kind: "model.turn", bytes: 2000 });
assert.equal(r.status, 200);
r = await cmd(OWNER, { kind: "approval.request", id: "apr_1", level: "tool", target: "pay_invoice", group: "grp_10" });
assert.equal(r.status, 200, JSON.stringify(r.data));
await member.until(() => member.cases.get(caseId)?.status === "waiting" && member.approvals.get("apr_1")?.status === "pending");
r = await cmd(MEMBER, { kind: "approval.decide", id: "apr_1", decision: "approved" });
assert.equal(r.status, 200);
await member.until(() => member.cases.get(caseId)?.status === "running" && member.approvals.get("apr_1")?.status === "approved");
r = await cmd(MEMBER, { kind: "approval.decide", id: "apr_1", decision: "rejected" });
assert.equal(r.status, 409);
log("4 approval request/decide reach the member's inbox rows; second decision refused: ok");

// 5. the agent never overwrites a person's answer.
r = await cmd(MEMBER, { kind: "answer.set", path: "invoice.total", value: 120 });
assert.equal(r.status, 200);
const agent = (c) => post(`/v1/orgs/${org}/cases/${caseId}/runtime`, { command: c });
r = await agent({ kind: "answer.set", path: "invoice.total", value: 999 });
assert.equal(r.status, 409, JSON.stringify(r.data));
r = await agent({ kind: "answer.set", path: "invoice.vendor", value: "Acme", review: true });
assert.equal(r.status, 200);
await member.until(() => member.cases.get(caseId)?.reviewCount === 1);
r = await cmd(MEMBER, { kind: "answer.confirm", path: "invoice.vendor" });
assert.equal(r.status, 200);
r = await agent({ kind: "answer.set", path: "invoice.vendor", value: "Other" });
assert.equal(r.status, 409);
await member.until(() => member.cases.get(caseId)?.reviewCount === 0);
log("5 agent can't overwrite a person's or a confirmed answer; review count follows: ok");

// 6. assignment and status changes.
r = await cmd(MEMBER, { kind: "assign", userIds: [MEMBER] });
await member.until(() => member.cases.get(caseId)?.assigneeIds?.includes(MEMBER));
r = await cmd(MEMBER, { kind: "status.set", status: "completed" });
await member.until(() => member.cases.get(caseId)?.status === "completed");
log("6 assign + status: ok");

// 7. revoke the member's grant: their tab drops the agent's rows.
const viaGroups = memberAgents.filter((g) => g.agentId === operated[0]);
for (const g of viaGroups) await post(`/debug/orgs/${org}/access`, { kind: "revoke", agentId: operated[0], groupId: g.groupId, by: OWNER });
await member.until(() => !member.cases.has(caseId));
const forbidden = await cmd(MEMBER, { kind: "thread.post", text: "hi" });
assert.equal(forbidden.status, 403);
log("7 revoke drops rows in the member's tab and refuses commands: ok");

// 8. reconnect with a cursor gets only the catch-up.
member.close();
await cmd(OWNER, { kind: "status.set", status: "running" });
const re = await member.connect();
log("8 reconnect catch-up:", re.frames, "frames", re.payloadBytes, "bytes");

// 9. delete the case: tombstone in tabs, audit event kept in the org chain.
const del = await call("DELETE", `/v1/orgs/${org}/cases/${caseId}`, undefined, H(OWNER));
assert.equal(del.status, 200, JSON.stringify(del.data));
await owner.until(() => !owner.cases.has(caseId));
const replay = await post(`/v1/orgs/${org}/cases`, { agentId: operated[0], title: "Invoice 1" }, { ...H(OWNER), "idempotency-key": "k1" });
assert.equal(replay.status, 410);
log("9 delete:", JSON.stringify(del.data), "replayed key after delete ->", replay.status);

const events = (await get(`/debug/orgs/${org}/audit-events?after=0&limit=1000`)).data;
log("audit events:", events.map((e) => e.action).join(", "));
log("stats:", JSON.stringify((await get(`/debug/orgs/${org}/stats`)).data));
owner.close(); member.close();
process.exit(0);

async function call(method, path, body, headers) {
  const res = await fetch((process.env.BASE ?? "http://localhost:8799") + path, { method, headers: { "content-type": "application/json", ...headers }, body: body && JSON.stringify(body) });
  return { status: res.status, data: await res.json() };
}
