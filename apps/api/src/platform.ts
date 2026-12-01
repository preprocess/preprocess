// The API's internal entrypoint for the platform's other Workers. The runtime
// reports case events here (the API is the one writer of the case index),
// OCRs a case's files through it (design doc 04), reads the secrets agent
// code receives when it loads that code (design doc 03) and the
// organization's model endpoints at case start (design doc 10).

import { orgId, withOrg } from "@preprocess/db/client";
import type { LogRecord } from "@preprocess/logs";
import type { SandboxEvent } from "@preprocess/sandbox";
import { WorkerEntrypoint } from "cloudflare:workers";

import { searchCases, type SearchRequest } from "./case-search.ts";
import { recordCaseEvent } from "./cases.ts";
import { pokeSync } from "./sync/publish.ts";
import { secretsVersion, secretValues, type DeploymentRef } from "./deploy.ts";
import type { CaseEvent } from "./cases.ts";
import type { Env, SandboxLayerResult } from "./env.ts";
import { deploymentLayer, layerBuilt } from "./sandbox-layers.ts";
import { recordEvalEvent } from "./evals.ts";
import type { EvalEvent } from "./evals.ts";
import { sendLogs } from "./logs.ts";
import { registeredEndpoints } from "./model-endpoints.ts";
import { proposeMemory, type MemoryProposal } from "./memories.ts";
import { ocrFile } from "./ocr.ts";
import { recordSandboxEvent, sandboxMaxSize, sizeAllowed } from "./sandbox.ts";
import { creditStop } from "./billing.ts";
import { spendGate, type SpendVerdict } from "./spend.ts";
import type { SandboxSize } from "@preprocess/sdk/protocol";

export class Platform extends WorkerEntrypoint<Env> {
  async caseEvent(event: CaseEvent) {
    await recordCaseEvent(this.env, event);
    await pokeSync(this.env, event.organizationId, [`cases:${event.agentId}`]);
  }

  // An eval case settling (design doc 09); it never reaches the case index.
  async evalEvent(event: EvalEvent) {
    await recordEvalEvent(this.env, event);
    if (event.status !== "running")
      await pokeSync(this.env, event.organizationId, [
        `evaluations:${event.agentId}`,
      ]);
  }

  // The agent's memory_propose tool (spec 10). The answer goes back to the
  // agent as the tool's result.
  async proposeMemory(proposal: MemoryProposal) {
    const result = await proposeMemory(this.env, proposal);
    if (result.result === "proposed")
      await pokeSync(this.env, proposal.organizationId, [
        `memories:${proposal.agentId}`,
        `cases:${proposal.agentId}`,
      ]);
    return result;
  }

  // The agent's search_cases tool (spec 10); the runtime passes the agent
  // and deployment from its own record, never from agent code.
  searchCases(request: SearchRequest) {
    return searchCases(this.env, request);
  }

  // The runtime calls this before each metered model, OCR or decide call and
  // halts the case with the returned reason when it is not "ok".
  async spendGate(organizationId: string): Promise<SpendVerdict> {
    const org = orgId(organizationId);
    const verdict = await withOrg(this.env, org, (tx) => spendGate(tx));
    if (verdict !== "ok") return verdict;
    // The credit stop (PRE-96): metered calls stop once Free or Team has no
    // credits left, until the Owner buys more. Without a started plan there
    // are no credits at all.
    return (await creditStop(this.env, org)) === "ok"
      ? "ok"
      : "credit_exhausted";
  }

  // A sandbox's start, wake, heartbeat, sleep, destroy or crash (spec 16a),
  // timed by the sandbox's Durable Object.
  sandboxEvent(event: SandboxEvent) {
    return recordSandboxEvent(this.env, event);
  }

  // Asked before a case's sandbox starts or wakes: the organization's size
  // guardrail as it is now (spec 5), then the spending limit and plan credit,
  // which sandbox time counts toward (spec 16a).
  async sandboxGate(
    organizationId: string,
    size: SandboxSize,
  ): Promise<SpendVerdict | "sandbox_size_not_allowed"> {
    const cap = await withOrg(this.env, orgId(organizationId), sandboxMaxSize);
    if (!sizeAllowed(cap, size)) return "sandbox_size_not_allowed";
    return this.spendGate(organizationId);
  }

  // Custom environments (spec 3): the layer a deployment's row names, and a
  // build's result for the row.
  sandboxLayer(deployment: DeploymentRef) {
    return deploymentLayer(this.env, deployment);
  }

  // A build settles the deployment and may promote it: the agent's row and
  // its deployments page change.
  async sandboxLayerBuilt(built: {
    deployment: DeploymentRef;
    result: SandboxLayerResult;
  }) {
    const result = await layerBuilt(this.env, built);
    const { organizationId, agentId } = built.deployment;
    await pokeSync(this.env, organizationId, [
      `agents:${agentId}`,
      `deployments:${agentId}`,
    ]);
    return result;
  }

  // Run-log records from the runtime and the Tail Worker (design doc 09).
  logs(records: LogRecord[]) {
    return sendLogs(this.env, records);
  }

  async ocrFile(file: { organizationId: string; fileId: string }) {
    const result = await ocrFile(
      this.env,
      orgId(file.organizationId),
      file.fileId,
    );
    return {
      markdown: result.pages.map((p) => p.markdown).join("\n\n"),
      pages: result.pages.length,
      costMicroUsd: result.costMicroUsd,
    };
  }

  // Asked on every call into agent code: a new version loads a fresh isolate,
  // so a rotated or revoked secret takes effect on the next call.
  secretsVersion(deployment: DeploymentRef) {
    return secretsVersion(this.env, deployment);
  }

  // At case start: the organization's registered model endpoints with their
  // keys (design doc 10), which the runtime holds in memory only, never in
  // its storage, capture or logs.
  modelEndpoints(organizationId: string) {
    return registeredEndpoints(this.env, organizationId);
  }

  // Only while an isolate loads; the values go straight into its env.
  secretValues(deployment: DeploymentRef) {
    return secretValues(this.env, deployment);
  }
}
