import { generateCases, LIST_OPTIONS, createFeed } from "../shared/feed.ts";
import {
  caseListPage,
  setSortMode,
  listEntries,
  type SortMode,
} from "../shared/list.ts";
import { DEFAULT_CASES_SEARCH } from "../shared/search.ts";
for (const n of [10000, 50000, 100000]) {
  const t0 = performance.now();
  const rows = generateCases(n);
  const gen = performance.now() - t0;
  const out: Record<string, unknown> = { n, gen: Math.round(gen) };
  for (const mode of ["parse", "iso"] as SortMode[]) {
    setSortMode(mode);
    const times = [];
    for (let i = 0; i < 5; i++) {
      const s = performance.now();
      const page = caseListPage(
        rows,
        { ...DEFAULT_CASES_SEARCH, view: i % 2 ? "waiting" : "all" },
        new Set(),
        LIST_OPTIONS,
      );
      listEntries(page.rows, page.groups, "status", new Set());
      times.push(performance.now() - s);
    }
    times.sort((a, b) => a - b);
    out[mode] = times.map((t) => Math.round(t));
  }
  setSortMode("iso");
  const qs = performance.now();
  caseListPage(
    rows,
    { ...DEFAULT_CASES_SEARCH, q: "leg" },
    new Set(),
    LIST_OPTIONS,
  );
  out.search = Math.round(performance.now() - qs);
  console.log(JSON.stringify(out));
}
