// Inbox read marks and the unread count, live (docs/design/11-live-sync.md).
// Marking read is optimistic: the items show read at once, the API records
// it, and the synced rows confirm it; a failed write shows them unread
// again. Kept apart from live-inbox.ts so the sidebar loads little.

import type { ServerMessage, SyncInboxItem } from "@preprocess/sync/protocol";
import { useEffect, useMemo, useSyncExternalStore } from "react";

import { useSyncedRows } from "../../lib/sync/synced-rows";
import {
  seedHolds,
  seedRows,
  seedUnread,
  useSyncStatus,
} from "../../lib/sync/connection";
import { useIdleSyncConnection } from "../../lib/sync/notice";
import { markApiInboxKeysRead } from "./inbox-api";

// Items marked read here whose rows don't say so yet, per organization.
const marking = new Map<string, ReadonlySet<string>>();
const listeners = new Set<() => void>();
const NONE: ReadonlySet<string> = new Set();

const setMarking = (organizationId: string, keys: ReadonlySet<string>) => {
  marking.set(organizationId, keys);
  for (const listener of listeners) listener();
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export function useMarking(organizationId: string) {
  return useSyncExternalStore(
    subscribe,
    () => marking.get(organizationId) ?? NONE,
    () => NONE,
  );
}

/**
 * Marks items read now, then in the API. Rejects, and shows them unread
 * again, when the API refuses.
 */
export async function markLiveInboxRead(
  organizationId: string,
  keys: readonly string[],
) {
  if (!keys.length) return;
  const before = marking.get(organizationId) ?? NONE;
  setMarking(organizationId, new Set([...before, ...keys]));
  try {
    await markApiInboxKeysRead({ data: keys });
  } catch (error) {
    const now = new Set(marking.get(organizationId) ?? NONE);
    for (const key of keys) now.delete(key);
    setMarking(organizationId, now);
    throw error;
  }
}

// Once the rows say read, the optimistic marks have done their job.
export function useSettledMarks(
  organizationId: string,
  rows: readonly SyncInboxItem[],
  pending: ReadonlySet<string>,
) {
  useEffect(() => {
    if (!pending.size) return;
    const read = new Set(rows.filter((r) => r.read).map((r) => r.id));
    const left = new Set([...pending].filter((key) => !read.has(key)));
    if (left.size !== pending.size) setMarking(organizationId, left);
  }, [organizationId, rows, pending]);
}

const unread = (rows: readonly SyncInboxItem[], pending: ReadonlySet<string>) =>
  rows.filter((r) => !r.read && !pending.has(r.id)).length;

/**
 * The sidebar's unread count, from live sync only: the tab's synced rows once
 * they are in, else the snapshot the page was rendered with (`seed`): its
 * inbox rows when it carried them (only /inbox's does), else the count its
 * `ready` names, else null (no count yet).
 */
export function useInboxUnread(
  organizationId: string | null,
  seed: readonly ServerMessage[] | null,
): number | null {
  const connection = useIdleSyncConnection(organizationId);
  const seeded = useMemo(() => seedRows(seed, "inbox"), [seed]);
  const rows = useSyncedRows(connection?.inbox ?? null, seeded);
  const pending = useMarking(organizationId ?? "");
  const { ready } = useSyncStatus(connection, "inbox");
  if (connection && ready) return unread(rows, pending);
  if (seedHolds(seed, "inbox")) return unread(seeded, pending);
  return seedUnread(seed);
}
