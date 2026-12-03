// Run capture (spec 12a): every case stores its full run, model calls, tool
// calls and results, tokens, cost and timing, in a versioned format in R2.
// Version 1 is one JSON document per case, written when the case ends; while
// it runs, the events live in the case's Durable Object.

export const CAPTURE_FORMAT = "preprocess.run";
export const CAPTURE_VERSION = 1;

export type CaptureEvent = {
  seq: number;
  at: string;
  kind:
    | "case.started"
    | "model.request"
    | "model.response"
    | "model.error"
    | "context.summary"
    | "tool.call"
    | "tool.result"
    | "mcp.call"
    | "case.completed"
    | "case.failed"
    | "case.halted"
    | "case.event"
    | "case.wait"
    | "approval.requested"
    | "approval.decided"
    | "platform.error"
    | "schema.answer"
    | "schema.error"
    | "decide"
    | "ocr"
    | "case.search";
  data: Record<string, unknown>;
};

// A model request stores what changed since the case's previous request as
// `delta`: the previous request's first `from` messages, then `messages`.
// Older requests store the whole `context`. The API gives reads the whole
// context of every request (apps/api/src/capture.ts expandContexts), so the
// capture keeps the shape of version 1.

// Micro-USD charged by kind (spec 16a); costMicroUsd is their sum.
export type Charges = { model: number; decide: number; ocr: number };

export type Usage = {
  input: number;
  output: number;
  costMicroUsd: number;
  charges: Charges;
};

export type RunCapture = {
  format: typeof CAPTURE_FORMAT;
  version: typeof CAPTURE_VERSION;
  organizationId: string;
  agentId: string;
  deploymentId: string;
  caseId: string;
  sdkVersion: string;
  model: string;
  status: "completed" | "failed";
  usage: Usage;
  events: CaptureEvent[];
};

// Stored files include the organization (spec 15).
export const captureKey = (c: {
  organizationId: string;
  agentId: string;
  caseId: string;
}) =>
  `${c.organizationId}/agents/${c.agentId}/cases/${c.caseId}/run.v${CAPTURE_VERSION}.json`;
