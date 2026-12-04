// Outbox delivery under injected faults: case-side drops before sending,
// org-side drops before applying, and acks lost after the org applied (and
// broadcast). Every case must land exactly once, in order, in the index, the
// open tab and the org audit chain; every case chain must verify inside it.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { OWNER, SyncClient, allAuditEvents, caseIdFor, get, machine, now, orgDefinition, pool, post, sleep, verifyAudit } from "./lib.mjs";

const N = Number(process.env.N ?? 200);
const DROP = Number(process.env.DROP ?? 0.3);
const org = `org_faults_${Date.now()}`;
const def = orgDefinition(org);
await post(`/debug/orgs/${org}/setup`, def);
const tab = new SyncClient(org, OWNER);
await tab.connect();
await post(`/debug/orgs/${org}/faults`, { drop: DROP, ackLoss: DROP });

const ids = Array.from({ length: N }, (_, i) => caseIdFor(org, `k${i}`));
const t0 = now();
let refused = 0;
await pool(20, ids, async (id, i) => {
  await post(`/debug/cases/${id}/faults`, { drop: DROP });
  const H = { "x-user": OWNER };
  const r = await post(`/v1/orgs/${org}/cases`, { agentId: def.agents[i % def.agents.length].id, title: `Case ${i}` }, { ...H, "idempotency-key": `k${i}` });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const cmd = async (c) => {
    for (let t = 0; ; t++) {
      const res = await post(`/v1/orgs/${org}/cases/${id}/commands`, c, H);
      if (res.status === 200) return res;
      refused++;
      assert.ok(t < 20, JSON.stringify(res.data));
      await sleep(50);
    }
  };
  await cmd({ kind: "approval.request", id: `apr_${i}`, level: "tool", target: "pay", group: def.groups[i % def.groups.length].id });
  await cmd({ kind: "approval.decide", id: `apr_${i}`, decision: "approved" });
  await cmd({ kind: "answer.set", path: "invoice.total", value: i });
  await cmd({ kind: "assign", userIds: [OWNER] });
  await cmd({ kind: "status.set", status: "completed" });
});
const commandsMs = now() - t0;

// Faults off; the case objects' alarms redeliver what is still in their outboxes.
await post(`/debug/orgs/${org}/faults`, { drop: 0, ackLoss: 0 });
await pool(20, ids, (id) => post(`/debug/cases/${id}/faults`, { drop: 0 }));
const expectAudit = 1 + N * 6;
let st;
const t1 = now();
for (;;) {
  st = (await get(`/debug/orgs/${org}/stats`)).data;
  if (st.audit >= expectAudit && st.cases >= N) break;
  assert.ok(now() - t1 < 120_000, `not drained: ${JSON.stringify(st)}`);
  await sleep(250);
}
const drainMs = now() - t1;
const caseStats = await pool(20, ids, async (id) => (await get(`/debug/cases/${id}/stats`)).data);
assert.ok(caseStats.every((c) => c.outbox === 0), "outboxes not empty");
const failedDeliveries = caseStats.reduce((a, c) => a + c.deliveries.failed, 0);
assert.equal(st.cases, N);
assert.equal(st.approvals, N);
assert.equal(st.audit, expectAudit);
assert.equal(st.applied.gaps, 0);

// The open tab converged to the index without a gap.
await tab.until(() => ids.every((id) => tab.cases.get(id)?.status === "completed"), 30_000);
assert.ok(!tab.gap, "tab saw a gap");
for (const id of ids) assert.deepEqual(tab.cases.get(id).assigneeIds, [OWNER]);
const fresh = new SyncClient(org, OWNER);
await fresh.connect();
for (const id of ids) assert.deepEqual(fresh.cases.get(id), tab.cases.get(id));

// The chain: every event once, case links in case order, hashes verify.
const events = await allAuditEvents(org);
const audit = verifyAudit(events);
assert.equal(audit.cases, N);
assert.equal(new Set(events.map((e) => e.id)).size, events.length, "duplicate audit event");
const tampered = structuredClone(events);
tampered[Math.floor(tampered.length / 2)].data = { tampered: true };
assert.throws(() => verifyAudit(tampered));

const out = {
  bench: "faults", machine: machine(), cases: N, dropRate: DROP,
  commandsMs: Math.round(commandsMs), drainAfterFaultsOffMs: Math.round(drainMs),
  caseDeliveriesFailed: failedDeliveries, commandRetriesWhileIndexBehind: refused,
  org: { applyCalls: st.applied.calls, rowsApplied: st.applied.rows, duplicatesSkipped: st.applied.duplicates, gaps: st.applied.gaps },
  audit, tamperDetected: true,
};
console.log(JSON.stringify(out, null, 2));
mkdirSync(new URL("../results/", import.meta.url), { recursive: true });
writeFileSync(new URL(`../results/faults-${N}-${DROP}.json`, import.meta.url), JSON.stringify(out, null, 2));
tab.close(); fresh.close();
process.exit(0);
