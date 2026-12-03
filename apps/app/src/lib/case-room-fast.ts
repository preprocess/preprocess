import { createServerFn } from "@tanstack/react-start";

// Whether the case room shows held work at once and carries the thread in
// the document (PRE-196), and whether a return visit shows the work this tab
// last showed, per organization (server/flags.ts). Organization switches
// reload the page, so the browser asks once per tab.

type CaseRoomFlags = { fast: boolean; cache: boolean };

const caseRoomFlagsRead = createServerFn({ method: "GET" }).handler(
  async (): Promise<CaseRoomFlags> => {
    const { caseRoomFastOn, caseRoomCacheOn } =
      await import("../server/flags.server");
    const [fast, cache] = await Promise.all([
      caseRoomFastOn(),
      caseRoomCacheOn(),
    ]);
    return { fast, cache };
  },
);

let known: Promise<CaseRoomFlags> | null = null;

export const caseRoomFast = (): Promise<CaseRoomFlags> => {
  if (typeof document === "undefined") return caseRoomFlagsRead();
  known ??= caseRoomFlagsRead().catch(() => {
    known = null;
    return { fast: false, cache: false };
  });
  return known;
};
