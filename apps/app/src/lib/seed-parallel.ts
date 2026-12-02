import { createServerFn } from "@tanstack/react-start";

// Whether a page's seeds run together and give up after 400 ms (PRE-196),
// per organization (server/flags.ts). Organization switches reload the page,
// so the browser asks once per tab.

const seedParallelRead = createServerFn({ method: "GET" }).handler(async () => {
  const { seedParallelOn } = await import("../server/flags.server");
  return seedParallelOn();
});

let known: Promise<boolean> | null = null;

export const seedParallel = (): Promise<boolean> => {
  if (typeof document === "undefined") return seedParallelRead();
  known ??= seedParallelRead().catch(() => {
    known = null;
    return false;
  });
  return known;
};
