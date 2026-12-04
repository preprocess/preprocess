import * as Domain from "@alchemy.run/domain";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import { type Actor, sessionClient } from "../src/Actor.ts";
import { OrgId, UserId } from "../src/ids.ts";
import { PlatformApi } from "../src/PlatformApi.api.ts";

export const URL_ = process.env.URL ?? "http://localhost:1337";

/** A typed PlatformApi client over HTTP, signed in as one actor. */
export const clientAs = (actor: Actor) =>
  PlatformApi.client.pipe(
    Effect.provide(
      Layer.mergeAll(Domain.protocolHttp(URL_), sessionClient(actor)).pipe(Layer.provide(FetchHttpClient.layer)),
    ),
  );

export const agentActor = (orgId: string, agentId: string): Actor => ({ _tag: "Agent", orgId: OrgId.make(orgId), agentId });
export const person = (orgId: string, userId: string, role: "owner" | "admin" | "member" | "viewer", agents: Array<string> = []): Actor => ({
  _tag: "Person",
  orgId: OrgId.make(orgId),
  userId: UserId.make(userId),
  role,
  agents,
});

export const stats = (xs: Array<number>) => {
  const s = [...xs].sort((a, b) => a - b);
  const q = (p: number) => s[Math.min(s.length - 1, Math.floor(p * s.length))]!;
  return { n: s.length, p50: +q(0.5).toFixed(2), p95: +q(0.95).toFixed(2), max: +s[s.length - 1]!.toFixed(2) };
};

export const admin = async (path: string) => {
  const res = await fetch(URL_ + path);
  return res.json() as Promise<any>;
};
