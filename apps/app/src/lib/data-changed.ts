// What a write the browser makes changed, for this tab (design doc 11,
// Change notices). The API answers a successful write with the kinds its
// change notice announces (`CHANGED_HEADER`); the root refreshes the queries
// and route loaders that subscribe to them (lib/sync/notice.ts), as a notice
// would. Each write carries this tab's origin, so the notice for it, which
// other tabs and other people still get, is skipped here: the tab already
// refreshed. Writes that name no kinds announce nothing; synced rows arrive
// on the socket. API calls through apiFetch announce their own; server
// functions that write take staleAfterWrite.

import {
  WRITE_ORIGIN_HEADER,
  type ChangeKind,
} from "@preprocess/sync/protocol";
import { createMiddleware } from "@tanstack/react-start";

const CHANGED = "preprocess:data-changed";

/** This tab's id on its writes; null on the server. */
export const tabOrigin =
  typeof window === "undefined" ? null : crypto.randomUUID();

export type DataChange = {
  kinds: readonly ChangeKind[];
  /** When the write's answer arrived (Date.now()). */
  at: number;
};

export const announceChanges = (kinds: readonly ChangeKind[]) => {
  if (typeof window === "undefined" || !kinds.length) return;
  window.dispatchEvent(
    new CustomEvent<DataChange>(CHANGED, {
      detail: { kinds, at: Date.now() },
    }),
  );
};

export const onDataChanged = (listener: (change: DataChange) => void) => {
  const handle = (event: Event) =>
    listener((event as CustomEvent<DataChange>).detail);
  window.addEventListener(CHANGED, handle);
  return () => window.removeEventListener(CHANGED, handle);
};

/**
 * A server function that writes through the API: sends the tab's origin
 * along (api.server.ts forwards it) and announces what the API said changed.
 */
export const staleAfterWrite = createMiddleware({ type: "function" })
  .client(async ({ next }) => {
    const result = await next({
      headers: tabOrigin ? { [WRITE_ORIGIN_HEADER]: tabOrigin } : {},
    });
    const sent = result.context as { changed?: ChangeKind[] } | undefined;
    announceChanges(sent?.changed ?? []);
    return result;
  })
  .server(async ({ next }) => {
    const changed: ChangeKind[] = [];
    const result = await next({ sendContext: { changed } });
    const { writtenChanges } = await import("../server/api.server");
    changed.push(...writtenChanges());
    return result;
  });
