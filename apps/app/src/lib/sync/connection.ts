// The browser's live sync connection (docs/design/11-live-sync.md): one
// WebSocket per tab to the active organization's sync object, through the
// app's /v1 forward. It reconnects with backoff and resumes from its cursor;
// rows go to synced collections (collection.ts), one per entity: cases,
// agents and the person's inbox. There is no other data path for synced
// surfaces: while it reconnects, they show their last rows and say so.

import { reconnectDelay, SyncClient } from "@preprocess/sync/client";
import {
  CLOSE,
  SYNC_ENTITIES,
  type ChangeKind,
  type ServerMessage,
  type SyncAgent,
  type SyncCase,
  type SyncDelete,
  type SyncEntities,
  type SyncEntity,
  type SyncInboxItem,
  type SyncRow,
} from "@preprocess/sync/protocol";
import { useSyncExternalStore } from "react";

import { createSyncedCollection, type SyncedCollection } from "./collection";

export type SyncStatus =
  /** Not yet connected since the page opened. */
  | "connecting"
  | "live"
  /** Was live; trying again. Rows on screen are the last ones received. */
  | "reconnecting"
  /** The session ended: sign in again. */
  | "signed-out";

export class SyncConnection {
  readonly cases: SyncedCollection<SyncCase>;
  readonly agents: SyncedCollection<SyncAgent>;
  readonly inbox: SyncedCollection<SyncInboxItem>;
  #status: SyncStatus = "connecting";
  #ready = false;
  #held = new Set<SyncEntity>();
  #listeners = new Set<() => void>();
  #notices = new Set<(kinds: readonly ChangeKind[] | null) => void>();
  #ws: WebSocket | null = null;
  #attempt = 0;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #client: SyncClient;
  #closed = false;
  #seeding = false;

  constructor(
    readonly organizationId: string,
    seed: readonly ServerMessage[] | null,
  ) {
    this.cases = createSyncedCollection<SyncCase>(`cases:${organizationId}`);
    this.agents = createSyncedCollection<SyncAgent>(`agents:${organizationId}`);
    this.inbox = createSyncedCollection<SyncInboxItem>(
      `inbox:${organizationId}`,
    );
    this.#client = new SyncClient(
      {
        apply: (upserts, deletes, reset) => {
          this.cases.apply(
            rowsOf(upserts, "case"),
            idsOf(deletes, "case"),
            reset,
          );
          this.agents.apply(
            rowsOf(upserts, "agent"),
            idsOf(deletes, "agent"),
            reset,
          );
          this.inbox.apply(
            rowsOf(upserts, "inbox"),
            idsOf(deletes, "inbox"),
            reset,
          );
        },
        ready: (entities) => {
          this.#attempt = 0;
          // Notices sent while the tab was away are lost: after a reconnect,
          // everything listening refreshes once.
          if (this.#status === "reconnecting") this.#notify(null);
          this.#ready = true;
          // A page's seed carries only what it shows; the socket sends the
          // rest after paint.
          for (const entity of entities) {
            this.#held.add(entity);
            this.#collection(entity).markReady();
          }
          for (const listener of this.#listeners) listener();
          // Seeded rows are current, but the pipe isn't open yet.
          if (!this.#seeding) this.#set("live");
        },
        changed: (kinds) => this.#notify(kinds),
      },
      (message) => this.#ws?.send(JSON.stringify(message)),
      SYNC_ENTITIES,
    );
    if (seed) this.seed(seed);
    this.#connect();
  }

  get status() {
    return this.#status;
  }

  /** The first snapshot arrived; rows are there even while reconnecting. */
  get ready() {
    return this.#ready;
  }

  /** Rows of `entity` arrived, by a seed or the socket. */
  holds(entity: SyncEntity) {
    return this.#held.has(entity);
  }

  #collection(entity: SyncEntity) {
    return entity === "case"
      ? this.cases
      : entity === "agent"
        ? this.agents
        : this.inbox;
  }

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  /**
   * A page's snapshot, applied only while the socket hasn't said hello, so
   * the socket then resumes after it (design doc 11, Seeding).
   */
  seed(frames: readonly ServerMessage[]) {
    if (this.#ready || this.#ws?.readyState === WebSocket.OPEN) return;
    this.#seeding = true;
    this.#client.seed(frames);
    this.#seeding = false;
  }

  /**
   * Change notices (design doc 11): `kinds` that changed, or null after a
   * reconnect, when any may have.
   */
  onNotice(listener: (kinds: readonly ChangeKind[] | null) => void) {
    this.#notices.add(listener);
    return () => {
      this.#notices.delete(listener);
    };
  }

  #notify(kinds: readonly ChangeKind[] | null) {
    for (const listener of this.#notices) listener(kinds);
  }

  close() {
    this.#closed = true;
    if (this.#timer) clearTimeout(this.#timer);
    this.#ws?.close(1000, "closed");
  }

  #set(status: SyncStatus) {
    if (this.#status === status) return;
    this.#status = status;
    for (const listener of this.#listeners) listener();
  }

  #connect() {
    if (this.#closed) return;
    const url = new URL(
      `/v1/orgs/${encodeURIComponent(this.organizationId)}/sync`,
      window.location.href,
    );
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    const ws = new WebSocket(url);
    this.#ws = ws;
    let opened = false;
    ws.addEventListener("open", () => {
      opened = true;
      this.#client.open();
    });
    ws.addEventListener("message", (event) => {
      if (typeof event.data !== "string") return;
      this.#client.receive(JSON.parse(event.data) as ServerMessage);
    });
    ws.addEventListener("close", (event) => {
      if (this.#ws !== ws) return;
      this.#ws = null;
      if (this.#closed) return;
      if (event.code === CLOSE.unauthorized) {
        this.#set("signed-out");
        return;
      }
      if (this.#ready) this.#set("reconnecting");
      const attempt = this.#attempt++;
      const retry = () => {
        this.#timer = setTimeout(
          () => this.#connect(),
          reconnectDelay(attempt),
        );
      };
      if (opened) return retry();
      void upgradeRefused(attempt).then((next) => {
        if (this.#closed) return;
        if (next === "signed-out") this.#set("signed-out");
        else retry();
      });
    });
  }
}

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

const rowsOf = <E extends SyncEntity>(rows: readonly SyncRow[], entity: E) =>
  rows.flatMap((row) =>
    row.entity === entity ? [row.data as SyncEntities[E]] : [],
  );

const idsOf = (deletes: readonly SyncDelete[], entity: SyncEntity) =>
  deletes.flatMap((row) => (row.entity === entity ? [row.id] : []));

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

/**
 * The tab's connection for this organization, opened on first use. `seed`
 * is the snapshot the page was rendered with (design doc 11, Seeding): a new
 * connection starts from it and its socket resumes after it.
 */
export function syncConnection(
  organizationId: string,
  seed: readonly ServerMessage[] | null = null,
): SyncConnection | null {
  if (typeof window === "undefined") return null;
  if (current?.organizationId !== organizationId) {
    current?.close();
    current = new SyncConnection(organizationId, seed);
  } else if (seed) current.seed(seed);
  return current;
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
