// Profiles one interaction in an unminified build and attributes the main
// thread's time: CPU samples by source module and function, and trace events
// (script, style, layout, paint) by self time.
//
//   npx tsx bench/profile.ts react tab 10000
//
// Expects unminified builds served on 4183 (React) and 4184 (Effect UI):
//   npx vite build --config react/vite.config.ts --minify false --outDir $PWD/dist/react-prof
//   npx vite preview --config react/vite.config.ts --outDir $PWD/dist/react-prof --port 4183
// and the same for effect-ui on 4184. Rolldown's unminified output keeps a
// "// <module path>" line before each module, which maps samples to modules.
import { chromium, type Page } from "playwright";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";

const [framework = "react", action = "tab", nArg = "10000", query = ""] =
  process.argv.slice(2);
const target = {
  react: { url: "http://127.0.0.1:4183/", dist: "dist/react-prof/assets" },
  effect: { url: "http://127.0.0.1:4184/", dist: "dist/effect-prof/assets" },
}[framework];
if (!target) throw new Error("framework is react or effect");

const jsFile = readdirSync(target.dist).find((f) => f.endsWith(".js"))!;
const markers: { line: number; module: string }[] = [];
readFileSync(target.dist + "/" + jsFile, "utf8")
  .split("\n")
  .forEach((text, line) => {
    const m = /^\/\/ (\S+\.(?:m?[jt]sx?|cjs))$/.exec(text);
    if (m) markers.push({ line, module: m[1]! });
  });
const moduleAt = (line: number) => {
  let lo = 0;
  let hi = markers.length - 1;
  let found = "(bundle prelude)";
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (markers[mid]!.line <= line) {
      found = markers[mid]!.module;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found;
};
const packageOf = (module: string) => {
  const m = /node_modules\/((?:@[^/]+\/)?[^/]+)\/(.*)$/.exec(module);
  if (!m) return module;
  if (m[1] === "effect")
    return (
      "effect/" +
      (/^(?:dist|src)\/((?:ui\/)?(?:html\/)?(?:internal\/)?[^/.]+)/.exec(
        m[2]!,
      )?.[1] ?? m[2])
    );
  return m[1]!;
};

const settle = (page: Page) =>
  page.evaluate(
    () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 50))),
  );
const listKey = (page: Page) =>
  page.evaluate(
    () =>
      document
        .querySelector("[data-bench=list]")
        ?.getAttribute("data-rendered-key") ?? null,
  );
const keyChanged = (page: Page, before: string | null) =>
  page.waitForFunction(
    (b) =>
      (document
        .querySelector("[data-bench=list]")
        ?.getAttribute("data-rendered-key") ?? null) !== b,
    before,
    { polling: 10 },
  );
async function clickForKey(page: Page, selector: string) {
  const before = await listKey(page);
  await page.locator(selector).click();
  await keyChanged(page, before);
  await settle(page);
}

const actions: Record<string, (page: Page) => Promise<unknown>> = {
  async tab(page) {
    for (const view of ["waiting", "active", "done", "all"])
      await clickForKey(page, "[data-bench=tab][data-view=" + view + "]");
  },
  async grouping(page) {
    await page.locator("[data-bench=display-trigger]").click();
    for (const group of ["agent", "none", "status"])
      await clickForKey(
        page,
        "[data-bench=grouping][data-value=" + group + "]",
      );
    await page.keyboard.press("Escape");
    await settle(page);
  },
  async search(page) {
    await page.locator("[data-bench=search]").click();
    for (const ch of "refund") {
      const before = await listKey(page);
      await page.keyboard.press(ch);
      await keyChanged(page, before);
    }
    await settle(page);
  },
  async scroll(page) {
    await page.mouse.move(1430, 450);
    return page.evaluate(
      "new Promise((resolve) => {" +
        "const viewport = document.querySelector('[data-bench=viewport]');" +
        "const intervals = []; let last = performance.now(); const t0 = last;" +
        "const step = (now) => { intervals.push(now - last); last = now;" +
        "if (now - t0 >= 3000) { intervals.sort((a, b) => a - b); resolve({ frames: intervals.length, p50: intervals[intervals.length >> 1] }); return; }" +
        "viewport.scrollTop += 100; requestAnimationFrame(step); };" +
        "requestAnimationFrame(step); })",
    );
  },
  async scrollNoHover(page) {
    await page.mouse.move(700, 10);
    await page.mouse.move(700, 12);
    return page.evaluate(
      "new Promise((resolve) => {" +
        "const viewport = document.querySelector('[data-bench=viewport]');" +
        "const intervals = []; let last = performance.now(); const t0 = last;" +
        "const step = (now) => { intervals.push(now - last); last = now;" +
        "if (now - t0 >= 3000) { intervals.sort((a, b) => a - b); resolve({ frames: intervals.length, p50: intervals[intervals.length >> 1] }); return; }" +
        "viewport.scrollTop += 100; requestAnimationFrame(step); };" +
        "requestAnimationFrame(step); })",
    );
  },
  async open(page) {
    await page.locator("[data-bench=row]").first().click();
    await page.waitForSelector("[data-bench=case-page]");
    await settle(page);
  },
  async feed(page) {
    await page.evaluate("window.__feed.start(50)");
    await page.waitForTimeout(3000);
    await page.evaluate("window.__feed.stop()");
  },
};
const run = actions[action];
if (!run)
  throw new Error("action is one of " + Object.keys(actions).join(", "));

const browser = await chromium.launch();
const fresh = async () => {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
  });
  await page.addInitScript("globalThis.__name = (f) => f;");
  await page.goto(target.url + "?n=" + nArg + query);
  await page.waitForFunction("window.__benchReady === true", null, {
    timeout: 180000,
  });
  await page.waitForTimeout(500);
  return page;
};

// Pass 1: trace events, self time by name on the renderer main thread.
let page = await fresh();
await browser.startTracing(page, {
  categories: [
    "devtools.timeline",
    "disabled-by-default-devtools.timeline",
    "v8",
    "blink",
  ],
});
const t0 = Date.now();
const traceResult = await run(page);
const wall = Date.now() - t0;
const trace = JSON.parse((await browser.stopTracing()).toString()) as {
  traceEvents: {
    name: string;
    ph: string;
    ts: number;
    dur?: number;
    pid: number;
    tid: number;
    args?: { name?: string };
  }[];
};
await page.close();

const mains = trace.traceEvents.filter(
  (e) =>
    e.ph === "M" &&
    e.name === "thread_name" &&
    e.args?.name === "CrRendererMain",
);
const busiest = mains
  .map((m) => ({
    m,
    total: trace.traceEvents
      .filter((e) => e.pid === m.pid && e.tid === m.tid && e.ph === "X")
      .reduce((s, e) => s + (e.dur ?? 0), 0),
  }))
  .sort((a, b) => b.total - a.total)[0]!.m;
const events = trace.traceEvents
  .filter(
    (e) =>
      e.pid === busiest.pid &&
      e.tid === busiest.tid &&
      e.ph === "X" &&
      e.dur !== undefined,
  )
  .sort((a, b) => a.ts - b.ts || b.dur! - a.dur!);
const selfByName = new Map<string, number>();
const stack: { end: number; name: string; self: number }[] = [];
const pop = () => {
  const done = stack.pop()!;
  selfByName.set(done.name, (selfByName.get(done.name) ?? 0) + done.self);
};
for (const e of events) {
  while (stack.length && stack[stack.length - 1]!.end <= e.ts) pop();
  if (stack.length) stack[stack.length - 1]!.self -= e.dur!;
  stack.push({ end: e.ts + e.dur!, name: e.name, self: e.dur! });
}
while (stack.length) pop();
const busy =
  events.filter((e) => e.name === "RunTask").reduce((s, e) => s + e.dur!, 0) /
  1000;
const traceTop = [...selfByName]
  .map(([name, us]) => ({ name, ms: Math.round(us / 100) / 10 }))
  .sort((a, b) => b.ms - a.ms)
  .slice(0, 18);

// Pass 2: CPU profile on a fresh page, self time by module and function.
page = await fresh();
const cdp = await page.context().newCDPSession(page);
await cdp.send("Profiler.enable");
await cdp.send("Profiler.setSamplingInterval", { interval: 100 });
await cdp.send("Profiler.start");
await run(page);
const { profile } = (await cdp.send("Profiler.stop")) as {
  profile: {
    nodes: {
      id: number;
      callFrame: { functionName: string; url: string; lineNumber: number };
    }[];
    samples: number[];
    timeDeltas: number[];
  };
};
await browser.close();

const nodeById = new Map(profile.nodes.map((n) => [n.id, n]));
const selfByNode = new Map<number, number>();
profile.samples.forEach((id, i) => {
  const dt = profile.timeDeltas[i + 1] ?? 0;
  selfByNode.set(id, (selfByNode.get(id) ?? 0) + dt);
});
const byPackage = new Map<string, number>();
const byFunction = new Map<string, number>();
for (const [id, us] of selfByNode) {
  const { functionName, url, lineNumber } = nodeById.get(id)!.callFrame;
  const where = url.includes("/assets/")
    ? moduleAt(lineNumber)
    : url
      ? "(other script)"
      : functionName || "(native)";
  const pkg = url.includes("/assets/") ? packageOf(where) : where;
  byPackage.set(pkg, (byPackage.get(pkg) ?? 0) + us);
  const fn =
    (functionName || "(anonymous)") +
    " @ " +
    where.replace(/^node_modules\//, "");
  byFunction.set(fn, (byFunction.get(fn) ?? 0) + us);
}
const top = (m: Map<string, number>, k: number) =>
  [...m]
    .map(([name, us]) => ({ name, ms: Math.round(us / 100) / 10 }))
    .sort((a, b) => b.ms - a.ms)
    .slice(0, k);

const out = {
  framework,
  action,
  n: Number(nArg),
  wallMs: wall,
  mainThreadBusyMs: Math.round(busy),
  traceResult,
  traceSelfMs: traceTop,
  cpuByPackageMs: top(byPackage, 18),
  cpuByFunctionMs: top(byFunction, 25),
};
mkdirSync("bench/profiles", { recursive: true });
writeFileSync(
  "bench/profiles/" +
    framework +
    query.replace(/[&=]/g, "-") +
    "-" +
    action +
    "-" +
    nArg +
    ".json",
  JSON.stringify(out, null, 1),
);
console.log(JSON.stringify(out, null, 1));
