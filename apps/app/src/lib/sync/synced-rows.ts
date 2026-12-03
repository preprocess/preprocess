import { useCallback, useRef, useSyncExternalStore } from "react";

import type { SyncedCollection } from "./collection";

const NONE: readonly never[] = [];

/**
 * Every row, kept current as frames arrive. `serverRows` are the seed's rows
 * the page was rendered with, which hydration reads and the page keeps until
 * the connection opens.
 */
export function useSyncedRows<T extends { id: string }>(
  synced: SyncedCollection<T> | null,
  serverRows: readonly T[] = NONE,
): readonly T[] {
  // One array per committed change, so React re-renders once per frame.
  const cache = useRef<{ for: unknown; rows: readonly T[] } | null>(null);
  const subscribe = useCallback(
    (changed: () => void) => {
      if (!synced) return () => {};
      return synced.subscribe(() => {
        cache.current = null;
        changed();
      });
    },
    [synced],
  );
  const snapshot = () => {
    if (!synced) return serverRows;
    if (cache.current?.for !== synced)
      cache.current = { for: synced, rows: synced.rows() };
    return cache.current.rows;
  };
  return useSyncExternalStore(subscribe, snapshot, () => serverRows);
}
