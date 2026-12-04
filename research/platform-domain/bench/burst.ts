/// <reference types="node" />
import { readdirSync, readFileSync } from "node:fs";
import * as Effect from "effect/Effect";
import { CaseId, OrgId } from "../src/ids.ts";
import { admin, agentActor, clientAs, stats } from "./lib.ts";

/** N OpenCase commands across 10 agents at a given concurrency; then waits until every case is a row of the cases table. */
const [org, n, concurrency] = [process.argv[2]!, Number(process.argv[3]), Number(process.argv[4] ?? 50)];
const BASE = process.env.BASELINE;
const KIND = process.env.KIND ?? "cases";
/** User+system CPU of every workerd process, in ms. */
const workerdCpu = () => {
  let ticks = 0;
  for (const pid of readdirSync("/proc").filter((p: string) => /^\d+$/.test(p))) {
    try {
      if (readFileSync(`/proc/${pid}/comm`, "utf8").trim() !== "workerd") continue;
      const f = readFileSync(`/proc/${pid}/stat`, "utf8").split(") ")[1]!.split(" ");
      ticks += Number(f[11]) + Number(f[12]);
    } catch {}
  }
  return ticks * 10;
};
const program = Effect.gen(function* () {
  const clients = yield* Effect.forEach(Array.from({ length: 10 }, (_, a) => a), (a) => clientAs(agentActor(org, `agent_${a}`)));
  const lat: Array<number> = [];
  let failed = 0;
  const c0 = workerdCpu();
  const t0 = performance.now();
  yield* Effect.forEach(
    Array.from({ length: n }, (_, i) => i),
    (i) =>
      Effect.gen(function* () {
        const a = i % 10;
        const s = performance.now();
        if (BASE) {
          const res = yield* Effect.promise(() =>
            fetch(`${BASE}/${KIND}/${org}.${i}`, {
              method: "POST",
              headers: { authorization: "Bearer " + btoa(JSON.stringify(agentActor(org, `agent_${a}`))), "content-type": "application/json" },
              body: JSON.stringify({ _tag: "OpenCase", orgId: org, agentId: `agent_${a}`, title: `Burst case ${i}` }),
            }).then((r) => r.json()),
          );
          if (!(res as any).ok) failed++;
        } else {
          yield* clients[a]!.OpenCase({ caseId: CaseId.make(`${org}.${i}`), orgId: OrgId.make(org), agentId: `agent_${a}`, title: `Burst case ${i}` }).pipe(
            Effect.catch(() => Effect.sync(() => void failed++)),
          );
        }
        lat.push(performance.now() - s);
      }),
    { concurrency, discard: true },
  );
  const commandsMs = performance.now() - t0;
  let rows = 0;
  while (performance.now() - t0 < 30 * 60_000) {
    rows = (yield* Effect.promise(() => admin(`/admin/count?org=${org}`))).n;
    if (rows >= n - failed) break;
    yield* Effect.sleep("250 millis");
  }
  const rowsMs = performance.now() - t0;
  yield* Effect.sleep("2 seconds");
  const cpuMs = workerdCpu() - c0;
  return {
    n,
    concurrency,
    failed,
    commandsMs: Math.round(commandsMs),
    commandsPerSecond: Math.round((n / commandsMs) * 1000),
    latency: stats(lat),
    allRowsMs: Math.round(rowsMs),
    projectionLagAfterLastCommandMs: Math.round(rowsMs - commandsMs),
    rows,
    workerdCpuMsPerCase: +(cpuMs / n).toFixed(1),
  };
});
Effect.runPromise(program.pipe(Effect.scoped)).then(
  (r) => {
    console.log(JSON.stringify(r));
    process.exit(0);
  },
  (e) => {
    console.error("FAILED", e);
    process.exit(1);
  },
);
