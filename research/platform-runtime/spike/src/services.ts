import type { JsonValue } from "@earendil-works/chord/json";
import type { JsonObject } from "@earendil-works/pi-durable";

import { MockE2B } from "./mock-e2b.ts";
import type { SandboxApi } from "./sandbox.ts";

export type CaseToolCall = {
  readonly caseId: string;
  readonly tool: string;
  readonly args: JsonObject;
  /** Stable across reruns of the same call: the tool task's id. */
  readonly idempotencyKey: string;
};

/**
 * What the case object reaches outside itself. In production: an e2b client
 * built from E2B_API_KEY and E2B_DOMAIN, and the organization's tool endpoint.
 * Here: the mock E2B and an in-process tool service the tests configure.
 */
export const services: {
  sandbox: SandboxApi & MockE2B;
  /** "case": one env per case object, created lazily. "per-build": a fresh env each time pi asks, as @alchemy.run/pi beta.88 builds one. */
  envMode: "case" | "per-build";
  /** Round trips each per-build env spends before pi gets it (list + connect, plus the pi-env install check). */
  perBuildTrips: 2 | 3;
  /** How many times pi asked the host for an environment. */
  envBuilds: number;
  toolDelayMs: number;
  toolCalls: CaseToolCall[];
  callTool: (call: CaseToolCall) => Promise<JsonValue>;
} = {
  sandbox: new MockE2B(),
  envMode: "case",
  perBuildTrips: 3,
  envBuilds: 0,
  toolDelayMs: 0,
  toolCalls: [],
  async callTool(call) {
    services.toolCalls.push(call);
    if (services.toolDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, services.toolDelayMs));
    return { tool: call.tool, ok: true, echo: call.args };
  },
};
