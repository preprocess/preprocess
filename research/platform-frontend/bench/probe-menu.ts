import { chromium } from "playwright";
const url = process.argv[2]!;
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors: string[] = [];
page.on("pageerror", (e) => errors.push(String(e)));
await page.goto(url);
await page.waitForFunction(
  () => (globalThis as any).__benchReady === true,
  null,
  { timeout: 60000 },
);
const state = () =>
  page.evaluate(() => ({
    visibleBlockers: Array.from(
      document.querySelectorAll("[data-menu-blocker]"),
    ).filter(
      (e) =>
        (e as HTMLElement).offsetParent !== null ||
        getComputedStyle(e).display !== "none",
    ).length,
    expanded: Array.from(document.querySelectorAll("[aria-expanded=true]")).map(
      (e) => e.getAttribute("data-bench") ?? e.tagName,
    ),
    openMenus: Array.from(document.querySelectorAll("[role=menu][data-open]"))
      .length,
    active:
      document.activeElement?.getAttribute("data-bench") ??
      document.activeElement?.tagName,
  }));
const log: any[] = [];
const step = async (name: string, f: () => Promise<unknown>) => {
  await f();
  await page.waitForTimeout(200);
  log.push([name, await state()]);
};
await step("tab", () =>
  page.locator("[data-bench=tab][data-view=waiting]").click(),
);
await step("search", () => page.locator("[data-bench=search]").fill("refund"));
await step("clear", () => page.locator("[data-bench=search]").fill(""));
await step("display", () =>
  page.locator("[data-bench=display-trigger]").click(),
);
await step("grouping", () =>
  page.locator("[data-bench=grouping][data-value=agent]").click(),
);
await step("filter", () => page.locator("[data-bench=filter-trigger]").click());
await step("facet", () =>
  page.locator("[data-bench=filter-facet][data-facet=agent]").hover(),
);
await step("option", () =>
  page.locator("[data-bench=filter-option][data-facet=agent]").first().click(),
);
await step("esc", () => page.keyboard.press("Escape"));
await step("esc", () => page.keyboard.press("Escape"));
console.log(JSON.stringify({ log, errors }));
await browser.close();
