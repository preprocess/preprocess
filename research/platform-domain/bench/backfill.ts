import * as Effect from "effect/Effect";
import { CaseId } from "../src/ids.ts";
import { admin, clientAs, person } from "./lib.ts";

/**
 * After CaseIndex's version is bumped and its rows for one org were cleared:
 * one Domain call starts the local backfill; this times until the org's rows
 * are all back.
 */
const [org, expected] = [process.argv[2]!, Number(process.argv[3])];
const program = Effect.gen(function* () {
  const owner = yield* clientAs(person(org, "u_owner", "owner"));
  const t0 = performance.now();
  const first = performance.now();
  yield* owner.CaseDetail.get(CaseId.make(`${org}.0`)).pipe(Effect.catch(() => Effect.void));
  const firstCallMs = performance.now() - first;
  const samples: Array<[number, number]> = [];
  let n = 0;
  while (performance.now() - t0 < 20 * 60_000) {
    n = (yield* Effect.promise(() => admin(`/admin/count?org=${org}`))).n;
    samples.push([Math.round(performance.now() - t0), n]);
    if (n >= expected) break;
    yield* Effect.sleep("500 millis");
  }
  const at = (k: number) => samples.find(([, c]) => c >= k)?.[0] ?? null;
  return { org, expected, rows: n, firstCallMs: Math.round(firstCallMs), firstRowMs: at(1), halfMs: at(expected / 2), allRowsMs: at(expected) };
});
Effect.runPromise(program.pipe(Effect.scoped)).then(
  (r) => { console.log(JSON.stringify(r)); process.exit(0); },
  (e) => { console.error("FAILED", e); process.exit(1); },
);
