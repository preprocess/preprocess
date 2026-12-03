import type { LogRecord, PostHogEnv } from "@preprocess/logs";
import type { SandboxReporter } from "@preprocess/sandbox";

import type { Approval } from "./approvals.ts";
import type { Charges } from "./capture.ts";
import type { CaseRuntime } from "./case-runtime.ts";
import type { Layer, LayerResult } from "./layers.ts";
import type { SandboxLarge, SandboxMedium, SandboxSmall } from "./sandbox.ts";

// POSTHOG_KEY and POSTHOG_HOST (@preprocess/logs posthog.ts): set on our
// production and on a self-hosted install that names its own PostHog.
export type Env = PostHogEnv & {
  STAGE: string;
  // Set on our cloud, unset on a self-hosted install; read it through
  // @preprocess/runmode. Only our cloud prices model, decide and OCR calls.
  PREPROCESS_REGION?: string;
  // Where each model is served (@preprocess/models endpoints): Baseten for
  // Kimi, DeepSeek and decide, the Workers AI binding for Qwen, an install's
  // own MODEL_ENDPOINTS, and MODEL_SERVICE_URL (the stub) for the rest.
  BASETEN_API_KEY?: string;
  AI?: Ai;
  MODEL_ENDPOINTS?: string;
  MODEL_SERVICE_URL?: string;
  MODEL_SERVICE_KEY?: string;
  CASE_RUNTIME: DurableObjectNamespace<CaseRuntime>;
  // Where a new case object is created: beside the API, which reads it on
  // every case room load. Unset on a self-hosted install.
  CASE_LOCATION_HINT?: DurableObjectLocationHint;
  // Case sandboxes (spec 3), one class per size (sandbox.ts).
  SANDBOX_SMALL: DurableObjectNamespace<SandboxSmall>;
  SANDBOX_MEDIUM: DurableObjectNamespace<SandboxMedium>;
  SANDBOX_LARGE: DurableObjectNamespace<SandboxLarge>;
  RUNS: R2Bucket;
  // Agent code (design doc 03): each deployment's bundle in BUNDLES, loaded
  // as a Dynamic Worker. TAIL (apps/tail) turns its console output and
  // exceptions into run logs.
  LOADER: WorkerLoader;
  BUNDLES: R2Bucket;
  TAIL?: Fetcher;
  // The API Worker's MCP token service (design doc 03). The runtime hands
  // each dispatch an McpBroker capability that calls it.
  MCP_SERVICE?: McpService;
  // The API Worker's internal entrypoint: the one writer of the case index,
  // and the OCR service for files (design doc 04). Unbound in the runtime's
  // own tests, where reports are only captured.
  PLATFORM?: Platform;
};

export type NetworkRules = { allow: string[]; block: string[] };

export type McpProps = {
  organizationId: string;
  agentId: string;
  deploymentId: string;
  // The case a tool call serves, so its MCP calls count in the case's run.
  caseId?: string;
};

export type McpService = {
  listTools(props: McpProps, server: string): Promise<unknown>;
  call(
    props: McpProps,
    server: string,
    tool: string,
    args: unknown,
  ): Promise<unknown>;
};

// What the runtime needs to know about the deployment a case runs on. The
// platform's deployment record supplies it; agent code never does.
export type Deployment = {
  organizationId: string;
  agentId: string;
  deploymentId: string;
  // The SHA-256 the deploy recorded for the bundle; every load checks it.
  bundleHash: string;
  network: NetworkRules;
};

// A group with access to the agent: a grant on it, or Developers (doc 06).
// The agent sees these and never their members.
export type GroupRef = {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  access: "operator" | "viewer" | "developers";
};

export type MemoryRule = { id: string; text: string };

export type MemoryProposal = Pick<Deployment, "organizationId" | "agentId"> & {
  caseId: string;
  text: string;
  reason: string | null;
};

// The search_cases tool (spec 10). The agent, deployment and case come from
// the runtime's own record; an eval case names the case it replays.
export type CaseSearch = Pick<
  Deployment,
  "organizationId" | "agentId" | "deploymentId"
> & {
  caseId: string;
  query: string;
  limit: number;
  eval?: { sourceCaseId: string; input: string };
};

export type FoundCase = {
  id: string;
  title: string | null;
  completedAt: string;
  input: string;
  answer: string | null;
  answers: Record<string, unknown> | null;
  changed: string[];
};

export type ProposeResult =
  | { result: "proposed" | "duplicate"; id: string }
  | { result: "refused"; reason: string };

// size is absent from a case started before PRE-211.
export type CaseFile = {
  id: string;
  name: string;
  contentType: string;
  size?: number;
};

export type StartCase = Deployment & {
  caseId: string;
  input: { text: string; files?: CaseFile[] };
  groups?: GroupRef[];
  // The agent's accepted memory rules (spec 10), read into its instructions;
  // an eval run passes the snapshot it started with.
  memories?: MemoryRule[];
  // The agent's effective settings (apps/api/src/settings.ts): dashboard
  // overrides and organization defaults over the code's values. Null means
  // the runtime's own behavior.
  settings?: Settings;
  // Set for an eval case (design doc 09): a replay of a completed case whose
  // capture holds the results its side-effect tools return.
  eval?: { runId: string; sourceCaseId: string; captureKey: string };
};

// What an eval case reports once it settles, instead of case events: no
// inbox, webhooks or email.
export type EvalEvent = CaseKey & {
  runId: string;
  sourceCaseId: string;
  status: CaseStatus;
  waitingOn: string | null;
  reason: string | null;
  answers: Record<string, unknown> | null;
  costMicroUsd: number;
  charges?: Charges;
  captureKey: string;
};

export type Settings = {
  model: string;
  reasoning: string;
  ocr: boolean;
  // Absent from an API older than case search, which means off.
  searchCases?: boolean;
  timeoutSeconds: number | null;
  toolRetries: number | null;
  evals: { onPush: boolean };
  schedules: Record<string, { previews: boolean }>;
};

export type CaseKey = Pick<Deployment, "organizationId" | "agentId"> & {
  caseId: string;
};

export type CaseStatus =
  "running" | "waiting" | "halted" | "completed" | "failed" | "cancelled";

// credit_exhausted: Free or Team has no prepaid credits left (PRE-96).
export type SpendVerdict = "ok" | "spending_limit_reached" | "credit_exhausted";

export type CaseEvent = CaseKey &
  (
    | {
        type: "status";
        status: CaseStatus;
        waitingOn: string | null;
        reason: string | null;
        answers: Record<string, unknown> | null;
        error: { code: string; message: string } | null;
        haltReason?: Exclude<SpendVerdict, "ok">;
        // Everything the case has been charged so far (spec 16a), which the
        // spending limit reads from the case index, and its parts, which are
        // metered. The size of the run capture last stored, and of a
        // Computer-mode case's workspace, for storage.
        costMicroUsd?: number;
        charges?: Charges;
        captureBytes?: number;
        workspaceBytes?: number;
        // Set when the case waits on an approval, whose own event notifies.
        approvalId?: string;
        // On completion or failure: what the run used, for product
        // analytics. Counts and ids only.
        stats?: CaseStats;
        // On completion: what an eval suite keeps of the case (doc 09), and
        // the agent's final message for case search (spec 10).
        completed?: {
          input: StartCase["input"];
          captureKey: string;
          answer?: string;
        };
      }
    | {
        type: "mention";
        group: string;
        messageId: string;
        by: string;
        message: string;
      }
    | { type: "approval"; approval: Approval }
    // Fields still waiting for a person's review, after a run settles or a
    // person changes an answer.
    | { type: "review"; fields: string[] }
  );

export type CaseStats = {
  model: string;
  tokensIn: number;
  tokensOut: number;
  toolCalls: number;
  modelErrors: number;
  ocrPages: number;
  // Per MCP server slug the case called.
  mcp: { server: string; calls: number; errors: number }[];
};

export type Platform = {
  caseEvent(event: CaseEvent): Promise<void>;
  evalEvent(event: EvalEvent): Promise<void>;
  // The spending limit (design doc 04), asked before each metered model, OCR
  // or decide call.
  spendGate(organizationId: string): Promise<SpendVerdict>;
  ocrFile(file: {
    organizationId: string;
    fileId: string;
  }): Promise<{ markdown: string; pages: number; costMicroUsd: number }>;
  // The case's own files among fileIds in one read, in that order, their
  // bytes one after another in body.
  caseFiles(request: {
    organizationId: string;
    caseId: string;
    fileIds: string[];
  }): Promise<{
    files: { id: string; size: number }[];
    body: ReadableStream<Uint8Array>;
  }>;
  // Before a case's sandbox starts or wakes: the size guardrail as it is now,
  // then the spending limit and plan credit (spec 5 and 16a).
  sandboxGate(
    organizationId: string,
    size: string,
  ): Promise<SpendVerdict | "sandbox_size_not_allowed">;
  // Each sandbox's start, wake, heartbeat, sleep, destroy and crash, which
  // the API times and bills (spec 16a).
  sandboxEvent: SandboxReporter["sandboxEvent"];
  // Custom environments (spec 3): the layer a deployment's row names, and a
  // build's result for the row, which the API records, checks against the
  // size's disk and bills as storage.
  sandboxLayer(d: DeploymentRef): Promise<Layer | null>;
  sandboxLayerBuilt(built: {
    deployment: DeploymentRef;
    result: LayerResult;
  }): Promise<{ ok: true } | { error: string }>;
  // A Sandbox-mode case's /workspace was saved: the save's size in R2, which
  // replaces the last one's in storage.
  workspaceSaved(saved: CaseKey & { bytes: number }): Promise<void>;
  // Run-log records (design doc 09), queued for the API's consumer.
  logs(records: LogRecord[]): Promise<void>;
  // The memory_propose tool (spec 10); the answer is the tool's result.
  proposeMemory(proposal: MemoryProposal): Promise<ProposeResult>;
  searchCases(search: CaseSearch): Promise<{ cases: FoundCase[] }>;
  // The secrets a deployment's code receives (design doc 03): the version
  // names the current set, asked on every call; the values are read only
  // when an isolate loads.
  secretsVersion(d: DeploymentRef): Promise<string>;
  secretValues(
    d: DeploymentRef,
  ): Promise<{ version: string; values: Record<string, string> }>;
  // The organization's registered model endpoints by model (design doc 10),
  // read at case start and held in memory only: never in storage, capture or
  // logs.
  modelEndpoints(
    organizationId: string,
  ): Promise<Record<string, RegisteredEndpoint>>;
};

// An endpoint's id, which capture records, its route, and whether it serves
// an organization model or overrides a catalogue one.
export type RegisteredEndpoint = {
  id: string;
  url: string;
  key: string;
  model: string;
  kind: "override" | "model";
};

export type DeploymentRef = Pick<
  Deployment,
  "organizationId" | "agentId" | "deploymentId"
>;
