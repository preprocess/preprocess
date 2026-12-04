// First sync of a tab (hello -> ready, every row applied) at growing index
// sizes, in several shapes, plus paging older rows on demand.
// env: SIZES (10000,50000,100000,1000000), RUNS (3)
import assert from "node:assert/strict";
import { MEMBER, OWNER, SyncClient, get, machine, now, orgDefinition, post, round, save, seedIndex, summary } from "./lib.mjs";

const SIZES = (process.env.SIZES ?? "10000,50000,100000,1000000").split(",").map(Number);
const RUNS = Number(process.env.RUNS ?? 3);
const MiB = (b) => round(b / 2 ** 20);
const variants = [
  ["owner: all rows, row objects (today's SyncCase shape), 500 per frame", OWNER, {}, {}],
  ["owner: all rows, column arrays, 2000 per frame", OWNER, { format: "cols", chunk: 2000 }, {}],
  ["owner: all rows, column arrays, 2000 per frame, permessage-deflate", OWNER, { format: "cols", chunk: 2000 }, { compress: true }],
  ["member (6% of agents): row objects, 500 per frame", MEMBER, {}, {}],
  ["owner: open cases + last 14 days, column arrays, 2000 per frame", OWNER, { format: "cols", chunk: 2000, windowDays: 14 }, {}],
];
for (const n of SIZES) {
  const org = `org_sync_${n}_${Date.now()}`;
  const def = orgDefinition(org);
  await post(`/debug/orgs/${org}/setup`, def);
  const b0 = (await get(`/debug/orgs/${org}/stats`)).data.bytes;
  const t = now();
  const seeded = await seedIndex(org, def, n, { days: 365 });
  const out = { bench: "initial-sync", machine: machine(), indexRows: n, seedMs: Math.round(now() - t), orgBytes: seeded.bytes, orgBytesPer1000Rows: Math.round(((seeded.bytes - b0) / n) * 1000), variants: [] };
  for (const [name, user, hello, opts] of variants) {
    const runs = [];
    for (let r = 0; r < (n >= 1_000_000 ? 2 : RUNS); r++) {
      const c = new SyncClient(org, user, opts);
      const res = await c.connect(hello);
      if (user === OWNER && !hello.windowDays) assert.equal(res.rows, n);
      runs.push(res);
      c.close();
      c.cases.clear();
    }
    const last = runs[runs.length - 1];
    out.variants.push({ name, runs: runs.length, readyMs: summary(runs.map((x) => x.ms)), rows: last.rows, frames: last.frames, payloadMiB: MiB(last.payloadBytes), wireMiB: last.wireBytes === null ? null : MiB(last.wireBytes), deflate: !!last.extensions?.includes?.("permessage-deflate") });
    console.error(n, name, JSON.stringify(out.variants.at(-1)));
  }
  // Older rows on demand, newest first, 500 at a time (Linear-style lazy load).
  const c = new SyncClient(org, OWNER);
  await c.connect({ format: "cols", chunk: 2000, windowDays: 14 });
  const pages = [];
  let before;
  for (let p = 0; p < 20; p++) {
    const r = await c.page({ limit: 500, before });
    pages.push(r.ms);
    before = r.next;
  }
  const agentPages = [];
  for (let p = 0; p < 20; p++) agentPages.push((await c.page({ limit: 500, agentId: def.agents[p].id })).ms);
  c.close();
  out.pageOf500 = summary(pages);
  out.pageOf500OneAgent = summary(agentPages);
  save(`sync-${n}`, out);
}
process.exit(0);
