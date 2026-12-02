import { createServerFn } from "@tanstack/react-start";

// Whether the case room shows held work at once and carries the thread in
// the document (PRE-196), per organization (server/flags.ts). Organization
// switches reload the page, so the browser asks once per tab.

const caseRoomFastRead = createServerFn({ method: "GET" }).handler(async () => {
  const { caseRoomFastOn } = await import("../server/flags.server");
  return caseRoomFastOn();
});

let known: Promise<boolean> | null = null;

export const caseRoomFast = (): Promise<boolean> => {
  if (typeof document === "undefined") return caseRoomFastRead();
  known ??= caseRoomFastRead().catch(() => {
    known = null;
    return false;
  });
  return known;
};
