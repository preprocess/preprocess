// Merges bench/run.ts's per-run files into one set of tables.
//   npx tsx bench/summarize.ts bench/results/a.jsonl bench/results/b.jsonl
//   FRAMEWORKS=react,effect npx tsx bench/summarize.ts bench/results/*.jsonl
import { readFileSync } from "node:fs";

import { summarize, tables, type Failure, type RunResult } from "./summary.ts";

const results: RunResult[] = [];
const failures: Failure[] = [];
for (const file of process.argv.slice(2)) {
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (!line.trim()) continue;
    const entry = JSON.parse(line) as RunResult | { failure: Failure };
    if ("failure" in entry) failures.push(entry.failure);
    else results.push(entry);
  }
}
const ordered = <T>(values: T[]) => [...new Set(values)];
const frameworks =
  process.env.FRAMEWORKS?.split(",") ??
  ordered(results.map((r) => r.framework));
const sizes = ordered(results.map((r) => r.n)).sort((a, b) => a - b);
const capMs = Number(process.env.CAP_MS ?? 10000);
const runs = frameworks.map(
  (f) =>
    f +
    " " +
    sizes
      .map((n) => results.filter((r) => r.framework === f && r.n === n).length)
      .join("/"),
);
console.log(
  [
    "Runs per size (" + sizes.join("/") + "): " + runs.join(", "),
    "",
    ...tables(
      summarize(results, failures, sizes, frameworks),
      sizes,
      frameworks,
      capMs,
    ),
  ].join("\n"),
);
