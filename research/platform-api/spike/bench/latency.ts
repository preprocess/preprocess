// Local latency in Miniflare (workerd), per stack's bundled Worker:
// - first request: new Miniflare, wait ready, time the first getCase (module
//   evaluation + first dispatch), COLD times
// - warm getCase: WARM sequential requests, p50/p95
// - burst: BURST createCase requests, CONCURRENCY in flight, p50/p95 and rate
// Miniflare's loopback dominates absolute numbers (see baseline); compare
// stacks against each other, never against production.

import { Miniflare } from "miniflare";
import { readFileSync } from "node:fs";
import { performance } from "node:perf_hooks";

const COLD = Number(process.env.COLD ?? 5), WARM = Number(process.env.WARM ?? 2000);
const BURST = Number(process.env.BURST ?? 10000), CONCURRENCY = Number(process.env.CONCURRENCY ?? 50);
const q = (xs: number[], p: number) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * p))]!;
const headers = { authorization: "Bearer pp_cases:read,cases:write", "content-type": "application/json" };
const make = (stack: string) => new Miniflare({ modules: true, script: readFileSync(`dist/${stack}.worker.js`, "utf8"), compatibilityDate: "2026-08-01", compatibilityFlags: ["nodejs_compat"] });

for (const stack of process.argv.slice(2).length ? process.argv.slice(2) : ["baseline", "hono", "orpc", "effect"]) {
  const firsts: number[] = [];
  for (let i = 0; i < COLD; i++) {
    const mf = make(stack);
    await mf.ready;
    const t = performance.now();
    const res = await mf.dispatchFetch("http://api.local/v1/orgs/org_1/cases/case_1", { headers });
    await res.arrayBuffer();
    firsts.push(performance.now() - t);
    await mf.dispose();
  }
  const mf = make(stack);
  await mf.ready;
  const warm: number[] = [];
  for (let i = 0; i < WARM; i++) {
    const t = performance.now();
    const res = await mf.dispatchFetch("http://api.local/v1/orgs/org_1/cases/case_1", { headers });
    await res.arrayBuffer();
    warm.push(performance.now() - t);
  }
  const burst: number[] = [];
  let next = 0, failed = 0;
  const t0 = performance.now();
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    while (next < BURST) {
      const i = next++;
      const t = performance.now();
      const res = await mf.dispatchFetch("http://api.local/v1/orgs/org_1/cases", {
        method: "POST", headers: { ...headers, "idempotency-key": `k${i}` }, body: JSON.stringify({ agent: "invoice-triage", text: "hi" }),
      });
      await res.arrayBuffer();
      if (res.status !== 202) failed++;
      burst.push(performance.now() - t);
    }
  }));
  const seconds = (performance.now() - t0) / 1000;
  await mf.dispose();
  console.log(`${stack.padEnd(8)} first p50 ${q(firsts, 0.5).toFixed(1)}ms (${firsts.map((x) => x.toFixed(0)).join("/")})  warm getCase p50 ${q(warm, 0.5).toFixed(2)}ms p95 ${q(warm, 0.95).toFixed(2)}ms  burst ${BURST} creates: ${(BURST / seconds).toFixed(0)}/s p50 ${q(burst, 0.5).toFixed(1)}ms p95 ${q(burst, 0.95).toFixed(1)}ms failed ${failed}`);
}
