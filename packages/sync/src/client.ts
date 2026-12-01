// The client side of the protocol (protocol.ts), without a transport or a
// store: feed it frames, and it tells the store what to apply and the
// transport what to send. The app wires it to a WebSocket and to TanStack DB
// collections (apps/app/src/lib/sync); the simulation tests wire it to an
// in-memory server.

import type {
  ChangeKind,
  ClientMessage,
  ServerMessage,
  SyncDelete,
  SyncEntity,
  SyncRow,
} from "./protocol.ts";

export type SyncStore = {
  /** Apply rows and deletes as one change, in this order. */
  apply(
    upserts: readonly SyncRow[],
    deletes: readonly SyncDelete[],
    reset: boolean,
  ): void;
  /** The snapshot or catch-up finished; rows of `entities` are now current. */
  ready(entities: readonly SyncEntity[]): void;
  /**
   * Data that isn't synced row by row changed (protocol `changed`), by the
   * write of `origin` when the notice names one.
   */
  changed(kinds: readonly ChangeKind[], origin?: string): void;
};

export type SyncClientState = {
  readonly epoch: string | null;
  readonly cursor: number;
  /** A hello was sent and its `ready` hasn't arrived. */
  readonly syncing: boolean;
  /** Hellos sent because a frame didn't continue the cursor. */
  readonly gaps: number;
};

export class SyncClient {
  #epoch: string | null = null;
  #cursor = 0;
  #access: string | null = null;
  // The entities whose rows are current: what a seed carried, else all.
  #held: readonly SyncEntity[] = [];
  #syncing = false;
  #gaps = 0;
  // Snapshot rows buffered until `ready`, so a reset never shows an empty
  // list mid-way.
  #pending: SyncRow[] | null = null;

  constructor(
    private readonly store: SyncStore,
    private readonly send: (message: ClientMessage) => void,
    /** The entities to keep; omitted: cases only. */
    private readonly entities?: readonly SyncEntity[],
  ) {}

  get #kept(): readonly SyncEntity[] {
    return this.entities ?? ["case"];
  }

  get state(): SyncClientState {
    return {
      epoch: this.#epoch,
      cursor: this.#cursor,
      syncing: this.#syncing,
      gaps: this.#gaps,
    };
  }

  /**
   * Frames of the snapshot a page was rendered with, before any socket: the
   * same frames a hello with no epoch gets. The next open resumes from them.
   */
  seed(frames: readonly ServerMessage[]) {
    this.#syncing = true;
    for (const frame of frames) this.receive(frame);
    this.#syncing = false;
  }

  /** On every (re)connect: ask for what changed since the cursor. */
  open() {
    this.#hello();
  }

  #hello() {
    this.#syncing = true;
    this.#pending = null;
    const missing =
      this.#epoch === null
        ? []
        : this.#kept.filter((e) => !this.#held.includes(e));
    this.send({
      t: "hello",
      epoch: this.#epoch,
      cursor: this.#cursor,
      access: this.#access,
      ...(this.entities && { entities: this.entities }),
      ...(missing.length > 0 && { missing }),
    });
  }

  receive(message: ServerMessage) {
    switch (message.t) {
      case "reset":
        this.#epoch = message.epoch;
        this.#cursor = 0;
        this.#pending = [];
        return;
      case "rows":
        if (!this.#syncing) return;
        if (this.#pending) this.#pending.push(...message.rows);
        else this.store.apply(message.rows, message.deletes ?? [], false);
        return;
      case "ready": {
        if (!this.#syncing) return;
        if (this.#pending) this.store.apply(this.#pending, [], true);
        this.#pending = null;
        this.#epoch = message.epoch;
        this.#cursor = message.cursor;
        this.#access = message.access;
        this.#held = message.entities ?? this.#kept;
        this.#syncing = false;
        this.store.ready(this.#held);
        return;
      }
      case "changes":
        // Frames sent before the server read our hello continue the old
        // cursor; the catch-up after `ready` covers them.
        if (this.#syncing) return;
        if (message.from !== this.#cursor) {
          this.#gaps += 1;
          this.#hello();
          return;
        }
        this.store.apply(message.upserts, message.deletes, false);
        this.#cursor = message.to;
        if (message.access !== undefined) this.#access = message.access;
        return;
      case "changed":
        this.store.changed(message.kinds, message.origin);
        return;
      case "directory":
        this.store.changed(["directory"]);
        return;
      default: {
        const exhaustive: never = message;
        return exhaustive;
      }
    }
  }
}

/**
 * Whether a notice of `kind` concerns a subscription to `subscribed`: the
 * kind itself, or any kind under it (`training` covers `training:<id>`,
 * `settings` every settings page).
 */
export const noticeMatches = (subscribed: string, kind: ChangeKind) =>
  kind === subscribed || kind.startsWith(`${subscribed}:`);

/** Reconnect delays: 0.5 s doubling to 30 s, with jitter. */
export const reconnectDelay = (attempt: number, random = Math.random) =>
  Math.min(30_000, 500 * 2 ** Math.min(attempt, 6)) * (0.5 + random() / 2);
