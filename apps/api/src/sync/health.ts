// The live sync pipe's health (docs/design/11-live-sync.md, Health). Sync
// objects and the API report what went wrong here, one SyncHealth object for
// the whole install, and GET /v1/sync/health answers 503 when the pipe is
// unhealthy: a WebSocket round trip through a Durable Object fails, or too
// many publishes, connects or access checks failed, or clients resynced, in
// the last five minutes. The status page probes it every minute and alerts
// #alerts on two failures in a row.

import { DurableObject } from "cloudflare:workers";

import type { Env } from "../env.ts";

export type SyncEvent =
  // A poke after a commit didn't reach the organization's object.
  | "publish_failed"
  // A tab's WebSocket upgrade failed in the API or the object.
  | "connect_failed"
  // Visibility or a session couldn't be checked; sockets were closed.
  | "access_failed"
  // A client with an older epoch or cursor got a full snapshot.
  | "resync"
  // A client missed a frame and asked again.
  | "gap"
  // A hello: what resyncs and gaps are counted against.
  | "hello"
  | "backfill"
  | "rebuild";

const WINDOW_MS = 5 * 60_000;
const BUCKET_MS = 60_000;

// Above these in five minutes the pipe reports unhealthy.
export const LIMITS: Partial<Record<SyncEvent, number>> = {
  publish_failed: 5,
  connect_failed: 5,
  access_failed: 5,
};
// Resyncs and gaps as a share of hellos, once there are enough hellos.
const RESYNC_SHARE = 0.5;
const RESYNC_MIN_HELLOS = 20;

export class SyncHealth extends DurableObject<Env> {
  // Per-minute counts. In memory: an evicted object has nothing worth
  // reporting, and a restart reads as healthy.
  #buckets = new Map<number, Map<SyncEvent, number>>();

  async record(event: SyncEvent): Promise<void> {
    const bucket = Math.floor(Date.now() / BUCKET_MS);
    const counts = this.#buckets.get(bucket) ?? new Map<SyncEvent, number>();
    counts.set(event, (counts.get(event) ?? 0) + 1);
    this.#buckets.set(bucket, counts);
    for (const key of this.#buckets.keys())
      if (key < bucket - WINDOW_MS / BUCKET_MS) this.#buckets.delete(key);
  }

  async counts(): Promise<Partial<Record<SyncEvent, number>>> {
    const since = Math.floor((Date.now() - WINDOW_MS) / BUCKET_MS);
    const total: Partial<Record<SyncEvent, number>> = {};
    for (const [bucket, counts] of this.#buckets)
      if (bucket > since)
        for (const [event, n] of counts) total[event] = (total[event] ?? 0) + n;
    return total;
  }

  // The round trip the health check makes: a hibernating WebSocket that
  // answers "ping" with "pong".
  override fetch(request: Request): Response {
    if (request.headers.get("upgrade") !== "websocket")
      return new Response("expected websocket", { status: 426 });
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1]);
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  override webSocketMessage(ws: WebSocket, message: string | ArrayBuffer) {
    if (message === "ping") ws.send("pong");
    ws.close(1000, "done");
  }
}

const health = (env: Env) =>
  env.SYNC_HEALTH.get(env.SYNC_HEALTH.idFromName("sync"));

/** Count an event; never throws, never waits on the health object. */
export const reportSync = (env: Env, event: SyncEvent) => {
  if (event !== "hello")
    console.warn(JSON.stringify({ event: `sync.${event}` }));
  health(env)
    .record(event)
    .catch(() => {});
};

const roundTrip = async (env: Env) => {
  const started = Date.now();
  const response = await health(env).fetch("https://sync/health", {
    headers: { upgrade: "websocket" },
  });
  const ws = response.webSocket;
  if (!ws) throw new Error(`upgrade answered ${response.status}`);
  ws.accept();
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("no pong in 5 s")), 5000);
    ws.addEventListener("message", (event) => {
      clearTimeout(timer);
      if (event.data === "pong") resolve();
      else reject(new Error("unexpected answer"));
    });
    ws.send("ping");
  });
  return Date.now() - started;
};

/** GET /v1/sync/health. */
export const syncHealth = async (env: Env) => {
  const problems: string[] = [];
  let roundTripMs: number | null = null;
  try {
    roundTripMs = await roundTrip(env);
  } catch (error) {
    problems.push(`round trip: ${String(error)}`);
  }
  const counts = await health(env)
    .counts()
    .catch((error: unknown) => {
      problems.push(`counts: ${String(error)}`);
      return {} as Partial<Record<SyncEvent, number>>;
    });
  for (const [event, limit] of Object.entries(LIMITS))
    if ((counts[event as SyncEvent] ?? 0) >= limit)
      problems.push(`${event}: ${counts[event as SyncEvent]} in 5 min`);
  const hellos = counts.hello ?? 0;
  const resyncs = (counts.resync ?? 0) + (counts.gap ?? 0);
  if (hellos >= RESYNC_MIN_HELLOS && resyncs / hellos > RESYNC_SHARE)
    problems.push(`resyncs: ${resyncs} of ${hellos} hellos in 5 min`);
  return {
    ok: problems.length === 0,
    roundTripMs,
    counts,
    problems,
  };
};
