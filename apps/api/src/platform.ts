// The API's internal entrypoint for the platform's other Workers. The runtime
// reports case events here (the API is the one writer of the case index),
// OCRs a case's files and reads their bytes through it (design doc 04,
// PRE-211), reads the secrets agent code receives when it loads that code
// (design doc 03) and the organization's model endpoints at case start
// (design doc 10).

import { orgId, withOrg } from "@preprocess/db/client";
import type { LogRecord } from "@preprocess/logs";
import type { SandboxEvent } from "@preprocess/sandbox";
import { WorkerEntrypoint } from "cloudflare:workers";

import type { SearchRequest } from "./case-search.ts";
import { pokeSync } from "./sync/publish.ts";
import type { DeploymentRef } from "./deploy.ts";
import type { CaseEvent } from "./cases.ts";
import type { Env, SandboxLayerResult } from "./env.ts";
import type { EvalEvent } from "./evals.ts";
import type { MemoryProposal } from "./memories.ts";
import type { SpendVerdict } from "./spend.ts";
import type { SandboxSize } from "@preprocess/sdk/protocol";

export class Platform extends WorkerEntrypoint<Env> {
  async caseEvent(event: CaseEvent) {
    const { recordCaseEvent } = await import("./cases.ts");
    await recordCaseEvent(this.env, event);
    await pokeSync(this.env, event.organizationId, [`cases:${event.agentId}`]);
  }

  // An eval case settling (design doc 09); it never reaches the case index.
  async evalEvent(event: EvalEvent) {
    const { recordEvalEvent } = await import("./evals.ts");
    await recordEvalEvent(this.env, event);
    if (event.status !== "running")
      await pokeSync(this.env, event.organizationId, [
        `evaluations:${event.agentId}`,
      ]);
  }

  // The agent's memory_propose tool (spec 10). The answer goes back to the
  // agent as the tool's result.
  async proposeMemory(proposal: MemoryProposal) {
    const { proposeMemory } = await import("./memories.ts");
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
  async searchCases(request: SearchRequest) {
    const { searchCases } = await import("./case-search.ts");
    return searchCases(this.env, request);
  }

  // The runtime calls this before each metered model, OCR or decide call and
  // halts the case with the returned reason when it is not "ok".
  async spendGate(organizationId: string): Promise<SpendVerdict> {
    const org = orgId(organizationId);
    const [{ spendGate }, { creditStop }] = await Promise.all([
      import("./spend.ts"),
      import("./billing.ts"),
    ]);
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
  async sandboxEvent(event: SandboxEvent) {
    const { recordSandboxEvent } = await import("./sandbox.ts");
    return recordSandboxEvent(this.env, event);
  }

  // Asked before a case's sandbox starts or wakes: the organization's size
  // guardrail as it is now (spec 5), then the spending limit and plan credit,
  // which sandbox time counts toward (spec 16a).
  async sandboxGate(
    organizationId: string,
    size: SandboxSize,
  ): Promise<SpendVerdict | "sandbox_size_not_allowed"> {
    const { sandboxMaxSize, sizeAllowed } = await import("./sandbox.ts");
    const cap = await withOrg(this.env, orgId(organizationId), sandboxMaxSize);
    if (!sizeAllowed(cap, size)) return "sandbox_size_not_allowed";
    return this.spendGate(organizationId);
  }

  // Custom environments (spec 3): the layer a deployment's row names, and a
  // build's result for the row.
  async sandboxLayer(deployment: DeploymentRef) {
    const { deploymentLayer } = await import("./sandbox-layers.ts");
    return deploymentLayer(this.env, deployment);
  }

  // A build settles the deployment and may promote it: the agent's row and
  // its deployments page change.
  async sandboxLayerBuilt(built: {
    deployment: DeploymentRef;
    result: SandboxLayerResult;
  }) {
    const { layerBuilt } = await import("./sandbox-layers.ts");
    const result = await layerBuilt(this.env, built);
    const { organizationId, agentId } = built.deployment;
    await pokeSync(this.env, organizationId, [
      `agents:${agentId}`,
      `deployments:${agentId}`,
    ]);
    return result;
  }

  // Run-log records from the runtime and the Tail Worker (design doc 09).
  async logs(records: LogRecord[]) {
    const { sendLogs } = await import("./logs.ts");
    return sendLogs(this.env, records);
  }

  async ocrFile(file: { organizationId: string; fileId: string }) {
    const { ocrFile } = await import("./ocr.ts");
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

  // A case's own file for its agent's prompt and sandbox (PRE-211); null for a
  // file of another case or organization.
  async caseFile(file: {
    organizationId: string;
    caseId: string;
    fileId: string;
  }) {
    const { readCaseFile } = await import("./cases.ts");
    return readCaseFile(this.env, file);
  }

  // A case's own files for its sandbox in one read (PRE-211): the ones of
  // fileIds that belong to the case, in that order, their bytes one after
  // another in body.
  async caseFiles(request: {
    organizationId: string;
    caseId: string;
    fileIds: string[];
  }) {
    const { readCaseFiles } = await import("./cases.ts");
    return readCaseFiles(this.env, request);
  }

  // Asked on every call into agent code: a new version loads a fresh isolate,
  // so a rotated or revoked secret takes effect on the next call.
  async secretsVersion(deployment: DeploymentRef) {
    const { secretsVersion } = await import("./deploy.ts");
    return secretsVersion(this.env, deployment);
  }

  // At case start: the organization's registered model endpoints with their
  // keys (design doc 10), which the runtime holds in memory only, never in
  // its storage, capture or logs.
  async modelEndpoints(organizationId: string) {
    const { registeredEndpoints } = await import("./model-endpoints.ts");
    return registeredEndpoints(this.env, organizationId);
  }

  // Only while an isolate loads; the values go straight into its env.
  async secretValues(deployment: DeploymentRef) {
    const { secretValues } = await import("./deploy.ts");
    return secretValues(this.env, deployment);
  }
}
