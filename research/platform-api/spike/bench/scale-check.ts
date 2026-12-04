// tsc --extendedDiagnostics on scale/<stack> RUNS times; prints the median of
// check time, total time and memory, and the (deterministic) instantiations.

import { execFileSync } from "node:child_process";

const RUNS = Number(process.env.RUNS ?? 3);
const pick = (out: string, label: string) => Number(out.match(new RegExp(`^${label}:\\s+([\\d.]+)`, "m"))?.[1]);
const median = (xs: number[]) => xs.sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;
for (const stack of process.argv.slice(2).length ? process.argv.slice(2) : ["hono", "orpc", "effect"]) {
  const runs = Array.from({ length: RUNS }, () => {
    const out = execFileSync("npx", ["tsc", "-p", `scale/${stack}/tsconfig.json`, "--extendedDiagnostics"], { encoding: "utf8" });
    return { check: pick(out, "Check time"), total: pick(out, "Total time"), memK: pick(out, "Memory used"), inst: pick(out, "Instantiations"), types: pick(out, "Types") };
  });
  console.log(`${stack.padEnd(7)} check ${median(runs.map((r) => r.check)).toFixed(2)}s  total ${median(runs.map((r) => r.total)).toFixed(2)}s  memory ${(median(runs.map((r) => r.memK)) / 1024).toFixed(0)} MB  instantiations ${runs[0]!.inst}  types ${runs[0]!.types}  (runs: ${runs.map((r) => r.check.toFixed(2)).join(", ")})`);
}
