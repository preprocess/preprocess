import { createServerFn } from "@tanstack/react-start";

// Whether the case room shows held work at once and carries the thread in
// the document (PRE-196), and whether a return visit shows the work this tab
// last showed, per organization (server/flags.ts). Organization switches
// reload the page, so the browser asks once per tab.

type CaseRoomFlags = { fast: boolean; cache: boolean; shell: boolean };

const caseRoomFlagsRead = createServerFn({ method: "GET" }).handler(
  async (): Promise<CaseRoomFlags> => {
    const { caseRoomFastOn, caseRoomCacheOn, caseRoomShellOn } =
      await import("../server/flags.server");
    const [fast, cache, shell] = await Promise.all([
      caseRoomFastOn(),
      caseRoomCacheOn(),
      caseRoomShellOn(),
    ]);
    return { fast, cache, shell };
  },
);

let known: Promise<CaseRoomFlags> | null = null;

export const caseRoomFast = (): Promise<CaseRoomFlags> => {
  if (typeof document === "undefined") return caseRoomFlagsRead();
  known ??= caseRoomFlagsRead().catch(() => {
    known = null;
    return { fast: false, cache: false, shell: false };
  });
  return known;
};
