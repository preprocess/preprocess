import { createServerFn } from "@tanstack/react-start";

// Whether a synced page reads in one API call (PRE-196's folds) or as it did
// before, per organization (server/flags.ts). Organization switches reload
// the page, so the browser asks once per tab.

const pageFoldsRead = createServerFn({ method: "GET" }).handler(async () => {
  const { pageFoldsOn } = await import("../server/flags.server");
  return pageFoldsOn();
});

let known: Promise<boolean> | null = null;

export const pageFolds = (): Promise<boolean> => {
  if (typeof document === "undefined") return pageFoldsRead();
  known ??= pageFoldsRead().catch(() => {
    known = null;
    return false;
  });
  return known;
};
