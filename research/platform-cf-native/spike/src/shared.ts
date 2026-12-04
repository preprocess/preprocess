import { createHash } from "node:crypto";
import type { CaseDO } from "./case.ts";
import type { OrgDO } from "./org.ts";

export type Env = {
  ORG: DurableObjectNamespace<OrgDO>;
  CASE: DurableObjectNamespace<CaseDO>;
  AUDIT: R2Bucket;
};

// Synchronous, so a hash can be computed inside transactionSync without an
// await that would let another event in between reading the head and
// writing the next link.
export const sha256 = (text: string) =>
  createHash("sha256").update(text).digest("hex");

export const ZERO_HASH = "0".repeat(64);

// RFC 8785-style canonical JSON for the spike: sorted keys, no undefined.
// (Numbers here are integers, so JSON.stringify's number form is canonical.)
export const canonical = (value: unknown): string => {
  if (value === null || value === undefined) return "null";
  if (typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
};

export const OPEN_STATUSES = ["queued", "running", "waiting", "halted"] as const;
export const OPEN_SQL = "('queued','running','waiting','halted')";

export type CaseStatus =
  | "queued"
  | "running"
  | "waiting"
  | "halted"
  | "completed"
  | "failed"
  | "cancelled";

// What the case DO tells the org DO about itself: the list row. Same fields
// as today's SyncCase (packages/sync/src/protocol.ts) plus two counts the
// Review and Inbox tabs need.
export type IndexBody = {
  id: string;
  agentId: string;
  agentSlug: string;
  environment: "production" | "preview";
  branch: string | null;
  status: CaseStatus;
  haltReason: string | null;
  waitingOnGroupId: string | null;
  assigneeIds: string[];
  source: "api" | "app" | "mcp" | "schedule";
  title: string | null;
  costMicroUsd: number;
  createdAt: number;
  updatedAt: number;
  completedAt: number | null;
  reviewCount: number;
  pendingApprovals: number;
};

export type ApprovalBody = {
  id: string;
  caseId: string;
  agentId: string;
  groupId: string | null;
  level: "completion" | "field" | "tool";
  target: string;
  status: "pending" | "approved" | "rejected";
  requestedAt: number;
};

// One link of a case's own chain, carried to the org chain by the outbox.
export type CaseAuditBody = {
  id: string;
  caseId: string;
  caseSeq: number;
  caseHash: string;
  occurredAt: number;
  actorType: "person" | "agent" | "api_key" | "platform";
  actorId: string;
  action: string;
  targetType: string | null;
  targetId: string | null;
  data: Record<string, unknown>;
};

export type OutboxRow = {
  seq: number;
  kind: "index" | "approval" | "audit" | "deleted";
  body: string;
};

export type Actor = { type: "person" | "agent" | "api_key" | "platform"; id: string };

export const iso = (ms: number | null) =>
  ms === null ? null : new Date(ms).toISOString();

export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
