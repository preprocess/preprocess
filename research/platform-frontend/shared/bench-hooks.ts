// Hooks both spikes call so the benchmark can time them. See CONTRACT.md.
import { setSortMode, type SortMode } from "./list";

/** Mark the first paint that shows rows: next frame after the commit. */
export function markRowsPainted() {
  requestAnimationFrame(() => {
    setTimeout(() => {
      if (performance.getEntriesByName("rows-painted").length === 0) {
        performance.mark("rows-painted");
        (globalThis as { __benchReady?: boolean }).__benchReady = true;
      }
    }, 0);
  });
}

/** Time a synchronous step under a performance measure name. */
export function timed<T>(name: string, fn: () => T): T {
  const t0 = performance.now();
  const value = fn();
  performance.measure(name, { start: t0, end: performance.now() });
  return value;
}

/**
 * Apply ?sortMode=parse|iso (iso when absent) and expose it to the benchmark
 * as window.__sortMode, so every result names the sort it ran.
 */
export function sortModeFromUrl(): SortMode {
  const mode: SortMode =
    new URLSearchParams(location.search).get("sortMode") === "parse"
      ? "parse"
      : "iso";
  setSortMode(mode);
  (globalThis as { __sortMode?: SortMode }).__sortMode = mode;
  return mode;
}
