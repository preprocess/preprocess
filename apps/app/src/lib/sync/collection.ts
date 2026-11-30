// The one place the app touches TanStack DB (pinned to 1.0.0-rc.1.6 while it
// is a release candidate; docs/design/11-live-sync.md). Synced rows live in a
// collection that only the sync connection writes, and components read them
// with useSyncedRows. Replacing TanStack DB means rewriting this file only.

import { createCollection } from "@tanstack/db";
import { useCallback, useRef, useSyncExternalStore } from "react";

type Writer<T extends { id: string }> = {
  begin: (options?: { snapshot?: boolean }) => void;
  write: (
    message:
      | { type: "insert" | "update"; key: string; value: T }
      | { type: "delete"; key: string },
  ) => void;
  commit: () => unknown;
  markReady: () => void;
};

export type SyncedCollection<T extends { id: string }> = {
  /** Apply one frame's rows and deletes; `reset` replaces every row. */
  apply(
    upserts: readonly T[],
    deletes: readonly string[],
    reset: boolean,
  ): void;
  /** The first snapshot is in. */
  markReady(): void;
  /** @internal for useSyncedRows. */
  readonly collection: ReturnType<typeof createSyncedRows<T>>["collection"];
};

const createSyncedRows = <T extends { id: string }>(id: string) => {
  let writer: Writer<T> | null = null;
  const collection = createCollection<T, string>({
    id,
    getKey: (row) => row.id,
    startSync: true,
    gcTime: 0,
    sync: {
      sync: (params) => {
        writer = params;
      },
    },
  });
  return { collection, writer: () => writer };
};

export function createSyncedCollection<T extends { id: string }>(
  id: string,
): SyncedCollection<T> {
  const { collection, writer } = createSyncedRows<T>(id);
  let ready = false;
  return {
    collection,
    apply(upserts, deletes, reset) {
      const w = writer();
      if (!w) throw new Error("synced collection is not syncing");
      if (!reset && upserts.length === 0 && deletes.length === 0) return;
      w.begin(reset ? { snapshot: true } : undefined);
      for (const value of upserts)
        w.write({
          type: !reset && collection.has(value.id) ? "update" : "insert",
          key: value.id,
          value,
        });
      if (!reset)
        for (const key of deletes)
          if (collection.has(key)) w.write({ type: "delete", key });
      w.commit();
    },
    markReady() {
      if (ready) return;
      ready = true;
      writer()?.markReady();
    },
  };
}

const NONE: readonly never[] = [];

/**
 * Every row, kept current as frames arrive. `serverRows` are the seed's rows
 * the page was rendered with, which hydration reads.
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
      const subscription = synced.collection.subscribeChanges(() => {
        cache.current = null;
        changed();
      });
      return () => subscription.unsubscribe();
    },
    [synced],
  );
  const snapshot = () => {
    if (!synced) return NONE;
    if (cache.current?.for !== synced)
      cache.current = {
        for: synced,
        rows: synced.collection.toArray as unknown as readonly T[],
      };
    return cache.current.rows;
  };
  return useSyncExternalStore(subscribe, snapshot, () => serverRows);
}
