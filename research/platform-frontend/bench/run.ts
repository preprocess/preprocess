// The benchmark: drives both spikes through the same interactions in headless
// Chromium and reports p50/p95 per framework and dataset size.
//
//   npx tsx bench/run.ts                    # both, 10k/50k/100k, 5 runs
//   SIZES=100000 RUNS=3 CPU_THROTTLE=4 npx tsx bench/run.ts
//
// Expects the production previews on 4173 (React) and 4174 (Effect UI).
// Every interaction is timed in the page: from the input event's timestamp
// (pointerdown, keydown, pointerover) to the first paint after the DOM shows
// the result (requestAnimationFrame, then a task: the frame has painted).
import { chromium, type Browser, type Page } from "playwright";
import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { gzipSync } from "node:zlib";
import { cpus, totalmem } from "node:os";

import { summarize, tables } from "./summary.ts";

// react: the app's code. react-tuned: CaseRow memoized and the parsed search
// kept stable. react-lean: tuned, and rows without their own ContextMenu and
// Tooltips, the row Effect UI draws. react-sync: lean, and the list rendered
// with the controls instead of behind useDeferredValue (a build of the same
// source served on 4175, so the main run's previews stay untouched).
const TARGETS: Record<string, { url: string; query: string; dist: string }> = {
  react: {
    url: "http://127.0.0.1:4173/",
    query: "",
    dist: "dist/react/assets",
  },
  "react-tuned": {
    url: "http://127.0.0.1:4173/",
    query: "&rows=tuned",
    dist: "dist/react/assets",
  },
  "react-lean": {
    url: "http://127.0.0.1:4173/",
    query: "&rows=lean",
    dist: "dist/react/assets",
  },
  "react-sync": {
    url: "http://127.0.0.1:4175/",
    query: "&rows=lean&defer=0",
    dist: "dist/react-next/assets",
  },
  effect: {
    url: "http://127.0.0.1:4174/",
    query: "",
    dist: "dist/effect-ui/assets",
  },
  // Effect UI with the Router's history restore on, its default.
  "effect-restore": {
    url: "http://127.0.0.1:4174/",
    query: "&restore=1",
    dist: "dist/effect-ui/assets",
  },
};
const SIZES = (process.env.SIZES ?? "10000,50000,100000")
  .split(",")
  .map(Number);
const RUNS = Number(process.env.RUNS ?? 5);
const THROTTLE = Number(process.env.CPU_THROTTLE ?? 1);
const FRAMEWORKS = (
  process.env.FRAMEWORKS ?? "react,react-tuned,react-lean,effect"
).split(",");
const SORT_MODE = process.env.SORT_MODE ?? "iso";
const FEED_RATE = Number(process.env.FEED_RATE ?? 50);
const OUT = process.env.OUT ?? "bench/results";
// An interaction that hasn't painted after this long is recorded at this
// value and counted as timed out, so its p50/p95 are lower bounds.
const CAP_MS = Number(process.env.CAP_MS ?? 10000);

declare global {
  interface Window {
    __arm: (
      kind: "key" | "visible",
      arg: string | null,
      events: readonly string[],
    ) => void;
    __run: {
      start: number;
      commit: number;
      end: number;
      done: boolean;
      compute: number;
      computes: number;
    };
    __scrollTest: (ms: number, px: number) => Promise<unknown>;
    __liveTest: (ms: number) => Promise<unknown>;
    __benchReady?: boolean;
    __sortMode?: string;
    __feed: {
      start(rate: number): void;
      stop(): void;
      stats: { frames: number; ops: number; applyMs: number };
    };
  }
}

// Installed before the app boots, identical for both spikes.
const instrument = () => {
  const computesSince = (start: number) => {
    const entries = performance
      .getEntriesByName("list-compute")
      .filter((m) => m.startTime >= start);
    return {
      compute: entries.reduce((sum, m) => sum + m.duration, 0),
      computes: entries.length,
    };
  };
  window.__arm = (kind, arg, events) => {
    const run = {
      start: 0,
      commit: 0,
      end: 0,
      done: false,
      compute: 0,
      computes: 0,
    };
    window.__run = run;
    const listKey = () =>
      document
        .querySelector("[data-bench=list]")
        ?.getAttribute("data-rendered-key") ?? null;
    const before = listKey();
    const check = () => {
      if (kind === "key") {
        const key = listKey();
        return key !== null && key !== before;
      }
      const el = document.querySelector(arg!);
      return el !== null && el.checkVisibility();
    };
    const onEvent = (event: Event) => {
      if (run.start === 0) run.start = event.timeStamp;
    };
    for (const type of events)
      addEventListener(type, onEvent, { capture: true });
    const finish = () => {
      if (run.commit !== 0) return;
      run.commit = performance.now();
      observer.disconnect();
      requestAnimationFrame(() =>
        setTimeout(() => {
          run.end = performance.now();
          Object.assign(run, computesSince(run.start));
          for (const type of events)
            removeEventListener(type, onEvent, { capture: true });
          run.done = true;
        }, 0),
      );
    };
    const observer = new MutationObserver(() => {
      if (run.start !== 0 && check()) finish();
    });
    observer.observe(document.documentElement, {
      subtree: true,
      childList: true,
      attributes: true,
    });
    const poll = () => {
      if (run.commit !== 0) return;
      if (run.start !== 0 && check()) finish();
      else requestAnimationFrame(poll);
    };
    requestAnimationFrame(poll);
  };

  // Scrolls the list by px every frame for ms, recording frame intervals and
  // frames whose viewport shows no row at 25/50/75% of its height.
  window.__scrollTest = (ms, px) =>
    new Promise((resolve) => {
      const viewport = document.querySelector<HTMLElement>(
        "[data-bench=viewport]",
      )!;
      const list = () => document.querySelector("[data-bench=list]");
      const firstRow = () =>
        document.querySelector("[data-bench=row]")?.getAttribute("data-id") ??
        null;
      const startRow = firstRow();
      const intervals: number[] = [];
      let blank = 0;
      let last = performance.now();
      const t0 = last;
      const step = (now: number) => {
        intervals.push(now - last);
        last = now;
        const rect = viewport.getBoundingClientRect();
        const container = list();
        for (const f of [0.25, 0.5, 0.75]) {
          const hit = document.elementFromPoint(
            rect.left + rect.width / 2,
            rect.top + rect.height * f,
          );
          if (
            !hit ||
            !container ||
            hit === container ||
            !container.contains(hit)
          ) {
            blank++;
            break;
          }
        }
        if (now - t0 >= ms) {
          resolve({
            intervals: intervals.slice(1),
            blank,
            startRow,
            endRow: firstRow(),
            scrollTop: viewport.scrollTop,
          });
          return;
        }
        viewport.scrollTop += px;
        requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    });

  // Watches frames and long tasks for ms while the live feed runs.
  window.__liveTest = (ms) =>
    new Promise((resolve) => {
      const longTasks: number[] = [];
      const observer = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) longTasks.push(entry.duration);
      });
      observer.observe({ type: "longtask" });
      const intervals: number[] = [];
      let last = performance.now();
      const t0 = last;
      const feedBefore = { ...window.__feed.stats };
      const step = (now: number) => {
        intervals.push(now - last);
        last = now;
        if (now - t0 >= ms) {
          observer.disconnect();
          const after = window.__feed.stats;
          resolve({
            intervals: intervals.slice(1),
            longTasks,
            elapsed: now - t0,
            feedFrames: after.frames - feedBefore.frames,
            feedOps: after.ops - feedBefore.ops,
            ...computesSince(t0),
          });
          return;
        }
        requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    });
};

type Sample = {
  total: number;
  commit: number;
  compute: number;
  computes: number;
  timedOut?: boolean;
};

async function measure(
  page: Page,
  kind: "key" | "visible",
  arg: string | null,
  events: readonly string[],
  action: () => Promise<unknown>,
): Promise<Sample> {
  await page.evaluate(([k, a, e]) => window.__arm(k, a, e), [
    kind,
    arg,
    events,
  ] as const);
  await action();
  const painted = await page
    .waitForFunction(() => window.__run.done, null, {
      timeout: CAP_MS,
      polling: 20,
    })
    .then(
      () => true,
      () => false,
    );
  if (!painted) {
    return page.evaluate((cap) => {
      const run = window.__run;
      return {
        total: cap,
        commit: cap,
        compute: run.compute,
        computes: run.computes,
        timedOut: true,
      };
    }, CAP_MS);
  }
  return page.evaluate(() => {
    const run = window.__run;
    return {
      total: run.end - run.start,
      commit: run.commit - run.start,
      compute: run.compute,
      computes: run.computes,
    };
  });
}

// Menus animate out; open the next one only once the last is gone, so a
// closing popup can't pass for the opening one.
const closed = (page: Page, selector: string) =>
  page.waitForFunction(
    (s) =>
      !Array.from(document.querySelectorAll(s)).some((el) =>
        el.checkVisibility(),
      ),
    selector,
    {
      timeout: 10000,
      polling: 20,
    },
  );

const CLICK = ["pointerdown"] as const;
const KEY = ["keydown"] as const;
const HOVER = ["pointerover"] as const;

async function heapMb(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("HeapProfiler.collectGarbage");
  const { usedSize } = (await cdp.send("Runtime.getHeapUsage")) as {
    usedSize: number;
  };
  await cdp.detach();
  return usedSize / 1024 / 1024;
}

async function oneRun(browser: Browser, framework: string, n: number) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  // tsx keeps function names with an __name helper the page doesn't have.
  await page.addInitScript("globalThis.__name = (f) => f;");
  await page.addInitScript(instrument);
  if (THROTTLE > 1) {
    const cdp = await context.newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: THROTTLE });
  }
  const target = TARGETS[framework]!;
  const url =
    target.url +
    "?n=" +
    n +
    target.query +
    (SORT_MODE === "parse" ? "&sortMode=parse" : "");
  await page.goto(url);
  await page.waitForFunction(() => window.__benchReady === true, null, {
    timeout: 180000,
    polling: 20,
  });
  const load = await page.evaluate(() => {
    const at = (name: string) =>
      performance.getEntriesByName(name)[0]?.startTime ?? null;
    const nav = performance.getEntriesByType("navigation")[0] as
      PerformanceNavigationTiming | undefined;
    return {
      fcp: at("first-contentful-paint"),
      boot: at("boot"),
      dataReady: at("data-ready"),
      rowsPainted: at("rows-painted"),
      domContentLoaded: nav?.domContentLoadedEventEnd ?? null,
      firstCompute:
        performance.getEntriesByName("list-compute")[0]?.duration ?? null,
      sortMode: window.__sortMode ?? null,
    };
  });
  const heapAfterLoad = await heapMb(page);
  const domNodes = await page.evaluate(
    () => document.getElementsByTagName("*").length,
  );
  const out: Record<string, Sample[]> = {
    tab: [],
    search: [],
    menuOpen: [],
    grouping: [],
    submenuOpen: [],
    filter: [],
    collapse: [],
    tabLive: [],
  };

  for (const view of ["waiting", "active", "done", "all"]) {
    out.tab!.push(
      await measure(page, "key", null, CLICK, () =>
        page.locator("[data-bench=tab][data-view=" + view + "]").click(),
      ),
    );
  }

  const search = page.locator("[data-bench=search]");
  await search.click();
  for (const ch of "refund") {
    out.search!.push(
      await measure(page, "key", null, KEY, () => page.keyboard.press(ch)),
    );
  }
  for (let i = 0; i < 6; i++) {
    out.search!.push(
      await measure(page, "key", null, KEY, () =>
        page.keyboard.press("Backspace"),
      ),
    );
  }
  await page.mouse.move(700, 10);

  // The display menu stays open after a pick, as in the app (Fluid's
  // multiple-selection dropdown and the kit's checkbox items both keep it).
  for (const group of ["agent", "none", "status"]) {
    out.menuOpen!.push(
      await measure(
        page,
        "visible",
        "[data-bench=grouping][data-value=" + group + "]",
        CLICK,
        () => page.locator("[data-bench=display-trigger]").click(),
      ),
    );
    out.grouping!.push(
      await measure(page, "key", null, CLICK, () =>
        page.locator("[data-bench=grouping][data-value=" + group + "]").click(),
      ),
    );
    await page.keyboard.press("Escape");
    await closed(page, "[data-bench=grouping]");
  }

  out.menuOpen!.push(
    await measure(
      page,
      "visible",
      "[data-bench=filter-facet][data-facet=agent]",
      CLICK,
      () => page.locator("[data-bench=filter-trigger]").click(),
    ),
  );
  out.submenuOpen!.push(
    await measure(
      page,
      "visible",
      "[data-bench=filter-option][data-facet=agent]",
      HOVER,
      () => page.locator("[data-bench=filter-facet][data-facet=agent]").hover(),
    ),
  );
  const options = page.locator("[data-bench=filter-option][data-facet=agent]");
  for (const index of [0, 1, 1, 0]) {
    out.filter!.push(
      await measure(page, "key", null, CLICK, () => options.nth(index).click()),
    );
  }
  await page.keyboard.press("Escape");
  await page.waitForTimeout(200);
  await page.keyboard.press("Escape");
  await closed(page, "[data-bench=filter-facet]");

  for (let i = 0; i < 4; i++) {
    out.collapse!.push(
      await measure(page, "key", null, CLICK, () =>
        page.locator("[data-bench=group-header]").first().click(),
      ),
    );
  }

  await page.mouse.move(1430, 450);
  const scroll = await page.evaluate(() => window.__scrollTest(3000, 100));

  await page.evaluate(() => {
    const viewport = document.querySelector<HTMLElement>(
      "[data-bench=viewport]",
    )!;
    viewport.scrollTop = 0;
  });
  await page.waitForTimeout(300);
  await page.evaluate((rate) => window.__feed.start(rate), FEED_RATE);
  const live = await page.evaluate(() => window.__liveTest(4000));
  for (const view of ["waiting", "active", "done", "all"]) {
    out.tabLive!.push(
      await measure(page, "key", null, CLICK, () =>
        page.locator("[data-bench=tab][data-view=" + view + "]").click(),
      ),
    );
  }
  await page.evaluate(() => window.__feed.stop());
  await page.waitForTimeout(500);
  const heapAfterRun = await heapMb(page);

  const open = await measure(
    page,
    "visible",
    "[data-bench=case-page]",
    CLICK,
    () => page.locator("[data-bench=row]").first().click(),
  );

  await context.close();
  return {
    framework,
    n,
    load,
    heapAfterLoad,
    heapAfterRun,
    domNodes,
    samples: out,
    scroll,
    live,
    open,
    errors,
  };
}

function bundle(framework: string) {
  const dir = TARGETS[framework]!.dist;
  const files = readdirSync(dir);
  const size = (ext: string) =>
    files
      .filter((f) => f.endsWith(ext))
      .reduce(
        (acc, f) => {
          const bytes = readFileSync(dir + "/" + f);
          return {
            raw: acc.raw + bytes.length,
            gzip: acc.gzip + gzipSync(bytes, { level: 9 }).length,
          };
        },
        { raw: 0, gzip: 0 },
      );
  return { js: size(".js"), css: size(".css") };
}

const browser = await chromium.launch();
const results: Awaited<ReturnType<typeof oneRun>>[] = [];
const failures: { framework: string; n: number; run: number; error: string }[] =
  [];
const started = new Date().toISOString();
const stamp = started.replace(/[:.]/g, "-");
const tag = "throttle" + THROTTLE + "-" + SORT_MODE;
mkdirSync(OUT, { recursive: true });
// Every run is on disk as soon as it ends, so a crash keeps what came before.
const rawFile = OUT + "/" + tag + "-" + stamp + ".jsonl";
for (const n of SIZES) {
  for (let run = 0; run < RUNS; run++) {
    for (const framework of FRAMEWORKS) {
      const t0 = Date.now();
      try {
        const result = await oneRun(browser, framework, n);
        results.push(result);
        appendFileSync(rawFile, JSON.stringify(result) + "\n");
        const timeouts = Object.values(result.samples)
          .flat()
          .filter((s) => s.timedOut).length;
        console.error(
          framework,
          n,
          "run",
          run + 1,
          "in",
          Date.now() - t0,
          "ms",
          timeouts ? timeouts + " timed out" : "",
          result.errors.length ? result.errors : "",
        );
      } catch (error) {
        const failure = { framework, n, run: run + 1, error: String(error) };
        failures.push(failure);
        appendFileSync(rawFile, JSON.stringify({ failure }) + "\n");
        console.error(
          framework,
          n,
          "run",
          run + 1,
          "FAILED",
          String(error).split("\n")[0],
        );
      }
    }
  }
}
await browser.close();

// ─── Summary ────────────────────────────────────────────────────────────────
const summary = summarize(results, failures, SIZES, FRAMEWORKS);

const meta = {
  started,
  finished: new Date().toISOString(),
  chromium:
    chromium.name() +
    " " +
    (await (async () => {
      const b = await chromium.launch();
      const v = b.version();
      await b.close();
      return v;
    })()),
  cpus: cpus().length + " x " + (cpus()[0]?.model ?? "unknown"),
  memoryGb: Math.round(totalmem() / 1024 ** 3),
  runs: RUNS,
  sizes: SIZES,
  cpuThrottle: THROTTLE,
  feedRate: FEED_RATE,
  capMs: CAP_MS,
  failures,
  sortMode: [...new Set(results.map((r) => r.load.sortMode))],
  bundles: Object.fromEntries(FRAMEWORKS.map((f) => [f, bundle(f)])),
};
writeFileSync(
  OUT + "/" + tag + "-" + stamp + ".json",
  JSON.stringify({ meta, summary, results }, null, 1),
);

const lines = [
  "# Benchmark " + tag + " (" + started + ")",
  "",
  "Machine: " +
    meta.cpus +
    ", " +
    meta.memoryGb +
    " GB; " +
    meta.chromium +
    "; runs " +
    RUNS +
    "; CPU throttle " +
    THROTTLE +
    "x; feed " +
    FEED_RATE +
    " ops/s; sort " +
    meta.sortMode.join(","),
  "",
  ...tables(summary, SIZES, FRAMEWORKS, CAP_MS),
];
lines.push("Bundles (bytes, gzip -9): " + JSON.stringify(meta.bundles));
writeFileSync(OUT + "/" + tag + "-" + stamp + ".md", lines.join("\n") + "\n");
console.log(lines.join("\n"));
