// Inbox read marks and the unread count, live (docs/design/11-live-sync.md).
// Marking read is optimistic: the items show read at once, the API records
// it, and the synced rows confirm it; a failed write shows them unread
// again. Kept apart from live-inbox.ts so the sidebar loads little.

import type { SyncInboxItem } from "@preprocess/sync/protocol";
import { useEffect, useSyncExternalStore } from "react";

import { useSyncedRows } from "../../lib/sync/collection";
import { useSyncStatus } from "../../lib/sync/connection";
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
 * The sidebar's unread count: live once the tab's sync connection holds the
 * inbox, `loaded` (the count the page was rendered with) until then.
 */
export function useInboxUnread(
  organizationId: string | null,
  loaded: number,
): number {
  const connection = useIdleSyncConnection(organizationId);
  const rows = useSyncedRows(connection?.inbox ?? null);
  const pending = useMarking(organizationId ?? "");
  const { ready } = useSyncStatus(connection);
  return connection && ready ? unread(rows, pending) : loaded;
}
