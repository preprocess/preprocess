// Diagnoses a tab switch during the live feed: does the list ever commit?
//   npx tsx bench/probe-live.ts <react|react-tuned|react-lean|effect> <n> [rate]
import { chromium } from "playwright";

const [framework = "react", nArg = "50000", rateArg = "50"] =
  process.argv.slice(2);
const query: Record<string, string> = {
  react: "",
  "react-tuned": "&rows=tuned",
  "react-lean": "&rows=lean",
  effect: "",
};
const port = framework === "effect" ? 4174 : 4173;
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.addInitScript("globalThis.__name = (f) => f;");
await page.goto("http://127.0.0.1:" + port + "/?n=" + nArg + query[framework]);
await page.waitForFunction(() => (window as any).__benchReady === true, null, {
  timeout: 180000,
});
const state = () =>
  page.evaluate(() => ({
    key: document
      .querySelector("[data-bench=list]")
      ?.getAttribute("data-rendered-key"),
    computes: performance.getEntriesByName("list-compute").length,
    lastComputeMs: Math.round(
      performance.getEntriesByName("list-compute").at(-1)?.duration ?? 0,
    ),
    feed: (window as any).__feed.stats,
  }));
await page.evaluate(
  (rate) => (window as any).__feed.start(rate),
  Number(rateArg),
);
await page.waitForTimeout(1000);
const before = await state();
const t0 = Date.now();
await page.locator("[data-bench=tab][data-view=waiting]").click();
const samples = [];
let committedAt: number | null = null;
while (Date.now() - t0 < 15000) {
  const s = await state();
  samples.push({ t: Date.now() - t0, ...s });
  if (s.key !== before.key) {
    committedAt = Date.now() - t0;
    break;
  }
  await page.waitForTimeout(500);
}
await page.evaluate(() => (window as any).__feed.stop());
const t1 = Date.now();
let afterStop: number | null = null;
if (committedAt === null) {
  await page
    .waitForFunction(
      (k) =>
        document
          .querySelector("[data-bench=list]")
          ?.getAttribute("data-rendered-key") !== k,
      before.key,
      { timeout: 30000, polling: 20 },
    )
    .then(
      () => {
        afterStop = Date.now() - t1;
      },
      () => {},
    );
}
console.log(
  JSON.stringify(
    {
      framework,
      n: Number(nArg),
      rate: Number(rateArg),
      before,
      committedAt,
      afterStopMs: afterStop,
      samples: samples.filter(
        (_, i) => i % 4 === 0 || i === samples.length - 1,
      ),
    },
    null,
    1,
  ),
);
await browser.close();
