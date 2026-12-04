// The one place the app touches TanStack DB (pinned to 1.0.0-rc.1.6 while it
// is a release candidate; docs/design/11-live-sync.md). Synced rows live in a
// collection that only the sync connection writes, and components read them
// with useSyncedRows (synced-rows.ts). Replacing TanStack DB means rewriting
// this file only. Only the sync socket (socket.ts) imports it, so it loads in
// the browser alone.

import { createCollection } from "@tanstack/db";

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
  /** Every row now. */
  rows(): readonly T[];
  /** Calls `changed` once per committed change; returns the unsubscribe. */
  subscribe(changed: () => void): () => void;
};

export function createSyncedCollection<T extends { id: string }>(
  id: string,
): SyncedCollection<T> {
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
  let ready = false;
  return {
    apply(upserts, deletes, reset) {
      const w = writer;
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
      writer?.markReady();
    },
    rows: () => collection.toArray,
    subscribe(changed) {
      const subscription = collection.subscribeChanges(changed);
      return () => subscription.unsubscribe();
    },
  };
}
