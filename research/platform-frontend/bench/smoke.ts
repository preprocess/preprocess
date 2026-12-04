// Smoke check: load a spike, wait for rows, exercise the hooks, screenshot.
import { chromium } from "playwright";

const url = process.argv[2]!;
const out = process.argv[3] ?? "smoke.png";
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors: string[] = [];
page.on("pageerror", (e) => errors.push(String(e)));
page.on("console", (m) => {
  if (m.type() === "error") errors.push(m.text());
});
const t0 = Date.now();
await page.goto(url);
await page.waitForFunction(
  () => (globalThis as any).__benchReady === true,
  null,
  { timeout: 60000 },
);
const loadMs = Date.now() - t0;
const rows = await page.locator("[data-bench=row]").count();
const closedMenuOptions = await page
  .locator("[data-bench=filter-option]")
  .count();
const domNodes = await page.evaluate(
  () => document.getElementsByTagName("*").length,
);
const tabs = await page.locator("[data-bench=tab]").allInnerTexts();
await page.screenshot({ path: out });
await page.locator("[data-bench=tab][data-view=waiting]").click();
await page.waitForTimeout(500);
const keyAfterTab = await page
  .locator("[data-bench=list]")
  .getAttribute("data-rendered-key");
await page.locator("[data-bench=search]").fill("refund");
await page.waitForTimeout(500);
const keyAfterSearch = await page
  .locator("[data-bench=list]")
  .getAttribute("data-rendered-key");
await page.locator("[data-bench=search]").fill("");
await page.locator("[data-bench=display-trigger]").click();
await page.locator("[data-bench=grouping][data-value=agent]").click();
await page.waitForTimeout(500);
const keyAfterGroup = await page
  .locator("[data-bench=list]")
  .getAttribute("data-rendered-key");
await page.locator("[data-bench=filter-trigger]").click();
await page.locator("[data-bench=filter-facet][data-facet=agent]").hover();
await page
  .locator("[data-bench=filter-option][data-facet=agent]")
  .first()
  .click();
await page.waitForTimeout(500);
await page.keyboard.press("Escape");
await page.waitForTimeout(200);
await page.keyboard.press("Escape");
await page.waitForTimeout(200);
const keyAfterFilter = await page
  .locator("[data-bench=list]")
  .getAttribute("data-rendered-key");
await page.evaluate(() => (globalThis as any).__feed.start(20));
await page.waitForTimeout(2000);
const feed = await page.evaluate(() => (globalThis as any).__feed.stats);
await page.evaluate(() => (globalThis as any).__feed.stop());
const viewport = page.locator("[data-bench=viewport]");
await viewport.evaluate((el) => (el.scrollTop = 20000));
await page.waitForTimeout(300);
const rowsAfterScroll = await page.locator("[data-bench=row]").count();
const rowIdsAfterScroll = await page
  .locator("[data-bench=row]")
  .evaluateAll((els) =>
    els.slice(0, 3).map((el) => el.getAttribute("data-case-row")),
  );
await page.locator("[data-bench=row]").first().click();
await page.waitForSelector("[data-bench=case-page]", { timeout: 5000 });
const caseId = await page
  .locator("[data-bench=case-page]")
  .getAttribute("data-id");
console.log(
  JSON.stringify(
    {
      loadMs,
      rows,
      tabs,
      keyAfterTab,
      keyAfterSearch,
      keyAfterGroup,
      keyAfterFilter,
      feed,
      rowsAfterScroll,
      rowIdsAfterScroll,
      closedMenuOptions,
      domNodes,
      caseId,
      errors: errors.slice(0, 5),
    },
    null,
    1,
  ),
);
await browser.close();
