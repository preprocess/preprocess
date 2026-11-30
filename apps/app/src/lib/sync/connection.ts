// The browser's live sync connection (docs/design/11-live-sync.md): one
// WebSocket per tab to the active organization's sync object, through the
// app's /v1 forward. It reconnects with backoff and resumes from its cursor;
// rows go to synced collections (collection.ts). There is no other data path
// for synced surfaces: while it reconnects, they show their last rows and
// say so.

import { reconnectDelay, SyncClient } from "@preprocess/sync/client";
import {
  CLOSE,
  type ChangeKind,
  type ServerMessage,
  type SyncCase,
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
  #status: SyncStatus = "connecting";
  #ready = false;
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
    this.#client = new SyncClient(
      {
        apply: (upserts, deletes, reset) =>
          this.cases.apply(
            upserts.map((row) => row.data),
            deletes.map((row) => row.id),
            reset,
          ),
        ready: () => {
          this.#attempt = 0;
          // Notices sent while the tab was away are lost: after a reconnect,
          // everything listening refreshes once.
          if (this.#status === "reconnecting") this.#notify(null);
          this.#ready = true;
          this.cases.markReady();
          // Seeded rows are current, but the pipe isn't open yet.
          if (!this.#seeding) this.#set("live");
        },
        changed: (kinds) => this.#notify(kinds),
      },
      (message) => this.#ws?.send(JSON.stringify(message)),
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
    ws.addEventListener("open", () => this.#client.open());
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
      this.#timer = setTimeout(
        () => this.#connect(),
        reconnectDelay(this.#attempt++),
      );
    });
  }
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

/** Whether this tab already holds current rows, so a page needs no seed. */
export const syncReady = () => current?.ready === true;

/** The connection's status, re-rendering when it changes. */
export function useSyncStatus(connection: SyncConnection | null): {
  status: SyncStatus;
  ready: boolean;
} {
  const status = useSyncExternalStore(
    connection?.subscribe ?? noop,
    () => connection?.status ?? "connecting",
    () => "connecting" as const,
  );
  return { status, ready: connection?.ready ?? false };
}

const noop = () => () => {};
