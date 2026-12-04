// The same burst as burst.mjs, issued from inside workerd by a debug route
// (Worker -> org authorize -> new case object -> outbox -> org apply ->
// tabs), so the dev server's HTTP proxy and Node's fetch are out of the path.
// env: N (10000), CONC (50,200), TABS (10)
import { OWNER, SyncClient, get, machine, now, orgDefinition, post, save } from "./lib.mjs";

const N = Number(process.env.N ?? 10_000);
const TABS = Number(process.env.TABS ?? 10);
const out = { bench: "burst-in-worker", machine: machine(), creates: N, openTabs: TABS, runs: [] };
for (const conc of (process.env.CONC ?? "50,200").split(",").map(Number)) {
  const org = `org_wburst_${conc}_${Date.now()}`;
  const def = orgDefinition(org);
  await post(`/debug/orgs/${org}/setup`, def);
  const tabs = [];
  for (let i = 0; i < TABS; i++) { const c = new SyncClient(org, i === 0 ? OWNER : def.members[20 + i].userId); await c.connect(); tabs.push(c); }
  const t0 = now();
  const r = (await post(`/debug/orgs/${org}/burst`, { n: N, conc, prefix: "w", agents: def.agents.map((a) => a.id), user: OWNER })).data;
  const createdMs = now() - t0;
  if (r.error) throw new Error(r.error);
  await tabs[0].until(() => tabs[0].cases.size >= N, 120_000);
  const tabMs = now() - t0;
  const st = (await get(`/debug/orgs/${org}/stats`)).data;
  out.runs.push({ concurrency: conc, allCreatedMs: Math.round(createdMs), createsPerSecond: Math.round(N / (createdMs / 1000)), createP50: r.p50, createP95: r.p95, ownerTabHasAllMs: Math.round(tabMs), indexed: st.cases, applied: st.applied });
  for (const c of tabs) c.close();
}
save(`burst-in-worker-${N}`, out);
process.exit(0);
