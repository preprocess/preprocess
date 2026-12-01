// The sync socket (connection.ts): loaded in the browser only, when a page
// first opens the connection.

import { reconnectDelay, SyncClient } from "@preprocess/sync/client";
import {
  CLOSE,
  SYNC_ENTITIES,
  type ChangeKind,
  type ServerMessage,
  type SyncAgent,
  type SyncCase,
  type SyncDelete,
  type SyncEntity,
  type SyncInboxItem,
} from "@preprocess/sync/protocol";

import { tabOrigin } from "../data-changed";
import { createSyncedCollection, type SyncedCollection } from "./collection";
import { rowsOf, upgradeRefused, type SyncStatus } from "./connection";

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
        // This tab's own write: it refreshed from the write's answer.
        changed: (kinds, origin) => {
          if (origin !== tabOrigin) this.#notify(kinds);
        },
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

const idsOf = (deletes: readonly SyncDelete[], entity: SyncEntity) =>
  deletes.flatMap((row) => (row.entity === entity ? [row.id] : []));
