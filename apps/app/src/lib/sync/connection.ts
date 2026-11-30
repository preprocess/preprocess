// The browser's live sync connection (docs/design/11-live-sync.md): one
// WebSocket per tab to the active organization's sync object, through the
// app's /v1 forward. It reconnects with backoff and resumes from its cursor;
// rows go to synced collections (collection.ts). There is no other data path
// for synced surfaces: while it reconnects, they show their last rows and
// say so.

import { reconnectDelay, SyncClient } from "@preprocess/sync/client";
import {
  CLOSE,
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
  #directory = new Set<() => void>();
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
          this.#ready = true;
          this.cases.markReady();
          // Seeded rows are current, but the pipe isn't open yet.
          if (!this.#seeding) this.#set("live");
        },
        directoryChanged: () => {
          for (const listener of this.#directory) listener();
        },
      },
      (message) => this.#ws?.send(JSON.stringify(message)),
    );
    if (seed) {
      this.#seeding = true;
      this.#client.seed(seed);
      this.#seeding = false;
    }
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

  /** Called when who may see what changed, so lookups refresh. */
  onDirectoryChange(listener: () => void) {
    this.#directory.add(listener);
    return () => {
      this.#directory.delete(listener);
    };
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
  }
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
