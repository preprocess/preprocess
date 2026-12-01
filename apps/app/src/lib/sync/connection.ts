// The browser's live sync connection (docs/design/11-live-sync.md): one
// WebSocket per tab to the active organization's sync object, through the
// app's /v1 forward (socket.ts). It reconnects with backoff and resumes from
// its cursor; rows go to synced collections (collection.ts), one per entity:
// cases, agents and the person's inbox. There is no other data path for
// synced surfaces: while it reconnects, they show their last rows and say so.
// This module is what pages, loaders and the shell import; it loads the
// socket itself only in the browser.

import { reconnectDelay } from "@preprocess/sync/client";
import type {
  ServerMessage,
  SyncEntities,
  SyncEntity,
  SyncRow,
} from "@preprocess/sync/protocol";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";

import type { SyncConnection } from "./socket";

export type { SyncConnection } from "./socket";

export type SyncStatus =
  /** Not yet connected since the page opened. */
  | "connecting"
  | "live"
  /** Was live; trying again. Rows on screen are the last ones received. */
  | "reconnecting"
  /** The session ended: sign in again. */
  | "signed-out";

/**
 * A socket that closed before it opened: a refused upgrade, which the
 * browser shows only as close 1006, and which an ended session causes. Ask
 * Better Auth whether the session is still there, only when the backoff
 * delay goes up (so a few times per outage, never every 30 s): no session
 * means signed out, like 4401; a session, or no answer (network, 5xx),
 * means retry.
 */
export async function upgradeRefused(
  attempt: number,
  getSession: () => Promise<Response> = () =>
    fetch("/api/auth/get-session", { credentials: "same-origin" }),
): Promise<"signed-out" | "retry"> {
  const rises =
    attempt === 0 ||
    reconnectDelay(attempt, () => 1) > reconnectDelay(attempt - 1, () => 1);
  if (!rises) return "retry";
  try {
    const response = await getSession();
    if (response.status === 401) return "signed-out";
    if (!response.ok) return "retry";
    return (await response.json()) === null ? "signed-out" : "retry";
  } catch {
    return "retry";
  }
}

export const rowsOf = <E extends SyncEntity>(
  rows: readonly SyncRow[],
  entity: E,
) =>
  rows.flatMap((row) =>
    row.entity === entity ? [row.data as SyncEntities[E]] : [],
  );

/** Whether a seed carried rows of `entity` (it may carry only some). */
export const seedHolds = (
  seed: readonly ServerMessage[] | null,
  entity: SyncEntity,
) =>
  seed?.some(
    (frame) =>
      frame.t === "ready" && (frame.entities?.includes(entity) ?? true),
  ) ?? false;

/** The person's unread inbox count a seed names; null when it names none. */
export const seedUnread = (seed: readonly ServerMessage[] | null) => {
  const ready = seed?.find((frame) => frame.t === "ready");
  return ready?.t === "ready" ? (ready.unread ?? null) : null;
};

/** A seed's rows of one entity, which the server renders and hydration reads. */
export function seedRows<E extends SyncEntity>(
  seed: readonly ServerMessage[] | null,
  entity: E,
): SyncEntities[E][] {
  return (
    seed?.flatMap((frame) =>
      frame.t === "rows" ? rowsOf(frame.rows, entity) : [],
    ) ?? []
  );
}

let current: SyncConnection | null = null;
let socket: Promise<{ SyncConnection: typeof SyncConnection }> | null = null;

/**
 * The tab's connection for this organization, opened on first use. `seed`
 * is the snapshot the page was rendered with (design doc 11, Seeding): a new
 * connection starts from it and its socket resumes after it. The socket's
 * code (TanStack DB with it) loads here, in the browser only, so the server
 * and a page's first paint never evaluate it.
 */
export async function syncConnection(
  organizationId: string,
  seed: readonly ServerMessage[] | null = null,
): Promise<SyncConnection | null> {
  if (typeof window === "undefined") return null;
  const loaded = await (socket ??= import("./socket")).catch(() => {
    socket = null;
    return null;
  });
  if (!loaded) return null;
  if (current?.organizationId !== organizationId) {
    current?.close();
    current = new loaded.SyncConnection(organizationId, seed);
  } else if (seed) current.seed(seed);
  return current;
}

/**
 * The page's connection, seeded with the snapshot it was rendered with: the
 * tab's open one at once, else the one opened after hydration. Null on the
 * server and until then, while the page shows its seed's rows.
 */
export function useSyncConnection(
  organizationId: string | null,
  seed: readonly ServerMessage[] | null,
): SyncConnection | null {
  const open = useMemo(() => {
    const connection = organizationId
      ? openSyncConnection(organizationId)
      : null;
    if (seed) connection?.seed(seed);
    return connection;
  }, [organizationId, seed]);
  const [opened, setOpened] = useState<SyncConnection | null>(null);
  useEffect(() => {
    if (open || !organizationId) return;
    let cancelled = false;
    void syncConnection(organizationId, seed).then((connection) => {
      if (!cancelled) setOpened(connection);
    });
    return () => {
      cancelled = true;
    };
  }, [open, organizationId, seed]);
  return (
    open ?? (opened && opened.organizationId === organizationId ? opened : null)
  );
}

/** The tab's connection for this organization if one is open; never opens one. */
export const openSyncConnection = (
  organizationId: string,
): SyncConnection | null =>
  current?.organizationId === organizationId ? current : null;

/** Whether this tab already holds current rows, so a page needs no seed. */
export const syncReady = () => current?.ready === true;

/**
 * The connection's status, and whether it holds rows of `entity`,
 * re-rendering when either changes.
 */
export function useSyncStatus(
  connection: SyncConnection | null,
  entity: SyncEntity,
): {
  status: SyncStatus;
  ready: boolean;
} {
  const status = useSyncExternalStore(
    connection?.subscribe ?? noop,
    () => connection?.status ?? "connecting",
    () => "connecting" as const,
  );
  const ready = useSyncExternalStore(
    connection?.subscribe ?? noop,
    () => connection?.holds(entity) ?? false,
    () => false,
  );
  return { status, ready };
}

const noop = () => () => {};
