// The org object's own work per case write: N deliveries (audit link + list
// row, as a new case sends them) applied back to back inside the object, so
// the Worker, the case objects and HTTP are out of the measurement.
// env: N (10000), TABS (0,20)
import { OWNER, SyncClient, machine, now, orgDefinition, post, save } from "./lib.mjs";

const N = Number(process.env.N ?? 10_000);
const out = { bench: "org-apply", machine: machine(), deliveries: N, runs: [] };
for (const tabs of (process.env.TABS ?? "0,20").split(",").map(Number)) {
  for (let run = 0; run < 3; run++) {
    const org = `org_apply_${tabs}_${run}_${Date.now()}`;
    const def = orgDefinition(org);
    await post(`/debug/orgs/${org}/setup`, def);
    const clients = [];
    for (let i = 0; i < tabs; i++) { const c = new SyncClient(org, i === 0 ? OWNER : def.members[20 + i].userId); await c.connect(); clients.push(c); }
    await post(`/debug/orgs/${org}/apply-prepare`, { n: N, prefix: `c${run}`, agents: def.agents.map((a) => a.id) });
    const t = now();
    const r = (await post(`/debug/orgs/${org}/apply-run`, {})).data;
    const ms = now() - t;
    if (tabs) await clients[0].until(() => clients[0].cases.size >= N, 60_000);
    const drained = now() - t;
    out.runs.push({ openTabs: tabs, run, ms: Math.round(ms), usPerDelivery: Math.round((ms / N) * 1000), deliveriesPerSecond: Math.round(N / (ms / 1000)), untilOwnerTabHasAllMs: tabs ? Math.round(drained) : null, bytes: r.bytes });
    for (const c of clients) c.close();
  }
}
save(`org-apply-${N}`, out);
process.exit(0);
