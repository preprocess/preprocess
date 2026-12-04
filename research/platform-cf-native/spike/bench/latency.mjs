// Write latency and change delivery to open tabs, through the API Worker.
//   ack:          POST .../commands until its response (case commit + outbox enqueue).
//   writeToTab:   the same POST until an open tab has the changed row.
//   commitToTab:  the case object's commit time (Date.now() there) until the tab
//                 has the row (Date.now() here; same machine, same clock).
//   runtimeEvent: a model-turn event (2 KB) committed in the case object only.
//   doPing:       Worker -> case object RPC with no SQL: the floor under all of it.
// env: ROWS index rows (10000), SOCKETS open tabs (20), N writes (300), CONC (10)
import assert from "node:assert/strict";
import { MEMBER, OWNER, SyncClient, access, get, machine, now, orgDefinition, pool, post, save, seedIndex, summary } from "./lib.mjs";

const ROWS = Number(process.env.ROWS ?? 10_000);
const SOCKETS = Number(process.env.SOCKETS ?? 20);
const N = Number(process.env.N ?? 300);
const CONC = Number(process.env.CONC ?? 10);
const org = `org_lat_${ROWS}_${Date.now()}`;
const def = orgDefinition(org);
await post(`/debug/orgs/${org}/setup`, def);
if (ROWS) await seedIndex(org, def, ROWS);
const { operated } = access(def, MEMBER);

const owner = new SyncClient(org, OWNER);
const member = new SyncClient(org, MEMBER);
await owner.connect();
await member.connect();
const others = [];
for (let i = 0; others.length < SOCKETS - 2; i++) {
  const c = new SyncClient(org, def.members[20 + i].userId);
  await c.connect();
  others.push(c);
}
const wall = (perfAt) => performance.timeOrigin + perfAt;

const cases = [];
for (let i = 0; i < CONC; i++) {
  const r = await post(`/v1/orgs/${org}/cases`, { agentId: operated[i % operated.length], title: `Latency ${i}` }, { "x-user": OWNER });
  assert.equal(r.status, 201);
  cases.push(r.data.id);
}
await member.until(() => cases.every((id) => member.cases.has(id)));

async function write(id, i) {
  const who = i % 2 ? MEMBER : OWNER;
  const t = now();
  const seenOwner = owner.until(() => owner.cases.get(id)?.assigneeIds?.[0] === who);
  const seenMember = member.until(() => member.cases.get(id)?.assigneeIds?.[0] === who);
  const r = await post(`/v1/orgs/${org}/cases/${id}/commands`, { kind: "assign", userIds: [who] }, { "x-user": OWNER });
  const ack = now() - t;
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const [o, m] = await Promise.all([seenOwner, seenMember]);
  return { ack, ownerTab: o.at - t, memberTab: m.at - t, commitToTab: wall(o.at) - r.data.at };
}

for (let i = 0; i < 30; i++) await write(cases[0], i);
const seq = [];
for (let i = 0; i < N; i++) seq.push(await write(cases[0], i));
const conc = (await pool(CONC, Array.from({ length: N }, (_, i) => i), (i) => write(cases[i % CONC], Math.floor(i / CONC)))).filter(Boolean);

const runtime = [];
const ping = [];
for (let i = 0; i < N; i++) {
  let t = now();
  const r = await post(`/v1/orgs/${org}/cases/${cases[0]}/runtime`, { kind: "model.turn", bytes: 2000 });
  runtime.push(now() - t);
  assert.equal(r.status, 200);
  t = now();
  await get(`/debug/cases/${cases[0]}/ping`);
  ping.push(now() - t);
}
const pick = (xs, k) => summary(xs.map((x) => x[k]));
const stats = (await get(`/debug/orgs/${org}/stats`)).data;
save(`latency-${ROWS}-${SOCKETS}`, {
  bench: "latency", machine: machine(), indexRows: ROWS, openTabs: SOCKETS, writes: N, concurrency: CONC,
  memberVisibleRows: member.cases.size,
  sequential: { ack: pick(seq, "ack"), writeToOwnerTab: pick(seq, "ownerTab"), writeToMemberTab: pick(seq, "memberTab"), commitToTab: pick(seq, "commitToTab") },
  [`concurrent${CONC}`]: { ack: pick(conc, "ack"), writeToOwnerTab: pick(conc, "ownerTab"), writeToMemberTab: pick(conc, "memberTab"), commitToTab: pick(conc, "commitToTab") },
  runtimeEventCommit: summary(runtime), workerToCaseObjectPing: summary(ping),
  orgBytes: stats.bytes,
});
for (const c of [owner, member, ...others]) c.close();
process.exit(0);
