// p50/p95 per framework, size and metric, from bench/run.ts's results. Used by
// run.ts at the end of a run and by summarize.ts to merge runs from disk.

type Sample = { total: number; compute: number; timedOut?: boolean };
export type RunResult = {
  framework: string;
  n: number;
  load: {
    rowsPainted: number | null;
    firstCompute: number | null;
    sortMode: string | null;
  };
  heapAfterLoad: number;
  heapAfterRun: number;
  domNodes: number;
  samples: Record<string, Sample[]>;
  scroll: unknown;
  live: unknown;
  open: Sample;
};
export type Failure = {
  framework: string;
  n: number;
  run: number;
  error: string;
};
export type Row = {
  n: number;
  framework: string;
  metric: string;
  samples: number;
  timedOut: number;
  p50: number;
  p95: number;
};

const pct = (values: number[], p: number) => {
  if (values.length === 0) return NaN;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[
    Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)
  ]!;
};
const r1 = (v: number) => (Number.isFinite(v) ? Math.round(v * 10) / 10 : NaN);

export function summarize(
  results: readonly RunResult[],
  failures: readonly Failure[],
  sizes: readonly number[],
  frameworks: readonly string[],
) {
  const summary: Row[] = [];
  for (const n of sizes) {
    for (const framework of frameworks) {
      const rs = results.filter((r) => r.framework === framework && r.n === n);
      const add = (metric: string, values: number[], timedOut = 0) =>
        summary.push({
          n,
          framework,
          metric,
          samples: values.length,
          timedOut,
          p50: r1(pct(values, 50)),
          p95: r1(pct(values, 95)),
        });
      add(
        "load: rows painted (ms from navigation)",
        rs.map((r) => r.load.rowsPainted ?? NaN),
      );
      add(
        "load: first list compute (ms)",
        rs.map((r) => r.load.firstCompute ?? NaN),
      );
      for (const key of [
        "tab",
        "search",
        "grouping",
        "filter",
        "collapse",
        "menuOpen",
        "submenuOpen",
        "tabLive",
      ]) {
        const samples = rs.flatMap((r) => r.samples[key] ?? []);
        add(
          key + ": input to paint (ms)",
          samples.map((s) => s.total),
          samples.filter((s) => s.timedOut).length,
        );
        if (
          [
            "tab",
            "search",
            "grouping",
            "filter",
            "collapse",
            "tabLive",
          ].includes(key)
        ) {
          add(
            key + ": minus list compute (ms)",
            samples.filter((s) => !s.timedOut).map((s) => s.total - s.compute),
          );
        }
      }
      add(
        "open case: click to paint (ms)",
        rs.map((r) => r.open.total),
        rs.filter((r) => r.open.timedOut).length,
      );
      add("failed runs", [
        failures.filter((f) => f.framework === framework && f.n === n).length,
      ]);
      const scrollIntervals = rs.flatMap(
        (r) => (r.scroll as { intervals: number[] }).intervals,
      );
      add("scroll: frame interval (ms)", scrollIntervals);
      add(
        "scroll: blank frames per run",
        rs.map((r) => (r.scroll as { blank: number }).blank),
      );
      const live = rs.map(
        (r) =>
          r.live as {
            intervals: number[];
            longTasks: number[];
            elapsed: number;
            feedFrames: number;
            computes: number;
          },
      );
      add(
        "live feed: frame interval (ms)",
        live.flatMap((l) => l.intervals),
      );
      add(
        "live feed: long-task share of time (%)",
        live.map(
          (l) => (100 * l.longTasks.reduce((a, b) => a + b, 0)) / l.elapsed,
        ),
      );
      add(
        "live feed: list computes per feed frame",
        live.map((l) => l.computes / Math.max(1, l.feedFrames)),
      );
      add(
        "heap after load (MB)",
        rs.map((r) => r.heapAfterLoad),
      );
      add(
        "heap after run (MB)",
        rs.map((r) => r.heapAfterRun),
      );
      add(
        "DOM nodes after load",
        rs.map((r) => r.domNodes),
      );
    }
  }
  return summary;
}

/** One Markdown table per size: a p50 and a p95 column per framework. */
export function tables(
  summary: readonly Row[],
  sizes: readonly number[],
  frameworks: readonly string[],
  capMs: number,
) {
  const metrics = [...new Set(summary.map((s) => s.metric))];
  const lines: string[] = [];
  for (const n of sizes) {
    lines.push(
      "## n = " + n,
      "",
      "| metric | " +
        frameworks.map((f) => f + " p50 | " + f + " p95").join(" | ") +
        " |",
      "|---|" + frameworks.map(() => "---|---").join("|") + "|",
    );
    for (const metric of metrics) {
      const cells = frameworks.map((f) => {
        const row = summary.find(
          (s) => s.n === n && s.framework === f && s.metric === metric,
        );
        if (!row) return "- | -";
        return (
          row.p50 +
          " | " +
          row.p95 +
          (row.timedOut
            ? " (" +
              row.timedOut +
              "/" +
              row.samples +
              " capped at " +
              capMs +
              ")"
            : "")
        );
      });
      lines.push("| " + metric + " | " + cells.join(" | ") + " |");
    }
    lines.push("");
  }
  return lines;
}
