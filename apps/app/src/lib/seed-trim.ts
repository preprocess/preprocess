import { createServerFn } from "@tanstack/react-start";

// Whether the shell preloads destinations after sync, and loaders share one
// seed and one directory read (PRE-196), per organization (server/flags.ts).
// Organization switches reload the page, so the browser asks once per tab.

const seedTrimRead = createServerFn({ method: "GET" }).handler(async () => {
  const { seedTrimOn } = await import("../server/flags.server");
  return seedTrimOn();
});

let known: Promise<boolean> | null = null;

export const seedTrim = (): Promise<boolean> => {
  if (typeof document === "undefined") return seedTrimRead();
  known ??= seedTrimRead().catch(() => {
    known = null;
    return false;
  });
  return known;
};
