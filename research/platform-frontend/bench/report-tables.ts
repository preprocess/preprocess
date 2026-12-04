// Prints REPORT.md's measurement tables from bench/run.ts's per-run files.
//   npx tsx bench/report-tables.ts bench/results/*.jsonl
import { readFileSync } from "node:fs";

import { summarize, type Failure, type RunResult } from "./summary.ts";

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
const all = [
  "react",
  "react-tuned",
  "react-lean",
  "react-sync",
  "effect",
  "effect-restore",
].filter((f) => results.some((r) => r.framework === f));
const sizes = [...new Set(results.map((r) => r.n))].sort((a, b) => a - b);
const summary = summarize(results, failures, sizes, all);
const cell = (
  n: number,
  framework: string,
  metric: string,
  withP95: boolean,
) => {
  const row = summary.find(
    (s) => s.n === n && s.framework === framework && s.metric === metric,
  );
  if (!row) return "–";
  const digits = metric.includes("per feed frame") ? 1 : 0;
  const ms = (v: number) =>
    !Number.isFinite(v) ? "–" : v >= 10000 ? "10 s+" : v.toFixed(digits);
  const capped = row.timedOut
    ? " [" + row.timedOut + "/" + row.samples + " over 10 s]"
    : "";
  return ms(row.p50) + (withP95 ? " (" + ms(row.p95) + ")" : "") + capped;
};
const k = (n: number) => n / 1000 + "k";

function table(
  title: string,
  frameworks: string[],
  rows: [string, string][],
  withP95 = true,
) {
  const out = [
    "**" + title + "**",
    "",
    "| | Cases | " + frameworks.join(" | ") + " |",
    "|---|---|" + frameworks.map(() => "---|").join(""),
  ];
  for (const [label, metric] of rows) {
    sizes.forEach((n, i) =>
      out.push(
        "| " +
          (i === 0 ? label : "") +
          " | " +
          k(n) +
          " | " +
          frameworks.map((f) => cell(n, f, metric, withP95)).join(" | ") +
          " |",
      ),
    );
  }
  return out.join("\n");
}

const react = all.filter((f) => f !== "effect-restore");
console.log(
  [
    "Runs per size: " +
      all
        .map(
          (f) =>
            f +
            " " +
            sizes
              .map(
                (n) =>
                  results.filter((r) => r.framework === f && r.n === n).length,
              )
              .join("/"),
        )
        .join(", ") +
      "; failed runs: " +
      failures.length,
    "",
    table("Input to paint, p50 (p95), ms", react, [
      ["Tab", "tab: input to paint (ms)"],
      ["Search keystroke", "search: input to paint (ms)"],
      ["Grouping", "grouping: input to paint (ms)"],
      ["Filter toggle", "filter: input to paint (ms)"],
      ["Collapse a group", "collapse: input to paint (ms)"],
      ["Tab during the live feed", "tabLive: input to paint (ms)"],
    ]),
    "",
    table("The same, minus list compute, p50 (p95), ms", react, [
      ["Tab", "tab: minus list compute (ms)"],
      ["Grouping", "grouping: minus list compute (ms)"],
      ["Filter toggle", "filter: minus list compute (ms)"],
      ["Tab during the live feed", "tabLive: minus list compute (ms)"],
    ]),
    "",
    table("Load, scroll, feed and memory, p50 (p95)", all, [
      [
        "Rows painted from navigation, ms",
        "load: rows painted (ms from navigation)",
      ],
      ["First list compute, ms", "load: first list compute (ms)"],
      ["Open a case, ms", "open case: click to paint (ms)"],
      ["Menu open, ms", "menuOpen: input to paint (ms)"],
      ["Scroll frame interval, ms", "scroll: frame interval (ms)"],
      ["Feed frame interval, ms", "live feed: frame interval (ms)"],
      ["Feed long-task share, %", "live feed: long-task share of time (%)"],
      [
        "List computes per feed frame",
        "live feed: list computes per feed frame",
      ],
      ["Heap after load, MB", "heap after load (MB)"],
    ]),
  ].join("\n"),
);
