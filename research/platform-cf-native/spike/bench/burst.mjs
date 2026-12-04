// A burst of case creates through one org object, with tabs open.
// Locally the Worker, every case object and the org object share one workerd
// process, so throughput here is a floor for the whole system; apply-bench
// times the org object's own share.
// env: N (10000), CONC (50), TABS (10)
import assert from "node:assert/strict";
import { OWNER, SyncClient, get, machine, now, orgDefinition, pool, post, save, summary } from "./lib.mjs";

const N = Number(process.env.N ?? 10_000);
const CONC = Number(process.env.CONC ?? 50);
const TABS = Number(process.env.TABS ?? 10);
const org = `org_burst_${Date.now()}`;
const def = orgDefinition(org);
await post(`/debug/orgs/${org}/setup`, def);
const b0 = (await get(`/debug/orgs/${org}/stats`)).data.bytes;
const owner = new SyncClient(org, OWNER);
await owner.connect();
const seen = new Map();
owner.listeners.add((msg, at) => { for (const r of msg.upserts?.case ?? []) if (!seen.has(r.id)) seen.set(r.id, at); });
const tabs = [];
for (let i = 0; i < TABS - 1; i++) { const c = new SyncClient(org, def.members[20 + i].userId); await c.connect(); tabs.push(c); }

const acks = new Map();
const lat = [];
const t0 = now();
await pool(CONC, Array.from({ length: N }, (_, i) => i), async (i) => {
  const t = now();
  const r = await post(`/v1/orgs/${org}/cases`, { agentId: def.agents[i % def.agents.length].id, title: `Burst ${i}` }, { "x-user": OWNER, "idempotency-key": `b${i}` });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  acks.set(r.data.id, now());
  lat.push(now() - t);
});
const createdMs = now() - t0;
let st;
for (;;) { st = (await get(`/debug/orgs/${org}/stats`)).data; if (st.cases >= N) break; await new Promise((r) => setTimeout(r, 100)); }
const indexedMs = now() - t0;
await owner.until(() => owner.cases.size >= N, 60_000);
const ackToTab = [...acks].map(([id, at]) => seen.get(id) - at);
save(`burst-${N}-${CONC}`, {
  bench: "burst", machine: machine(), creates: N, concurrency: CONC, openTabs: TABS,
  allCreatedMs: Math.round(createdMs), createsPerSecond: Math.round(N / (createdMs / 1000)),
  allIndexedMs: Math.round(indexedMs), createLatency: summary(lat), ackToOwnerTab: summary(ackToTab),
  orgBytesPerCase: Math.round((st.bytes - b0) / N), org: st,
});
for (const c of [owner, ...tabs]) c.close();
process.exit(0);
