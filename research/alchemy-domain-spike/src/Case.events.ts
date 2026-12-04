import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";
import { ApprovalId, OrgId, UserId } from "./ids.ts";

export const Status = Schema.Literals([
  "queued",
  "running",
  "waiting",
  "halted",
  "completed",
  "failed",
  "cancelled",
]);
export type Status = typeof Status.Type;
export const By = Schema.Struct({
  kind: Schema.Literals(["user", "system"]),
  id: Schema.String,
});

/** Every event names its org and agent, so org- and agent-keyed views route by them. */
const scope = { orgId: OrgId, agentId: Schema.String };

export class CaseCreated extends Domain.Event("CaseCreated", {
  ...scope,
  title: Schema.NullOr(Schema.String),
  source: Schema.Literals(["api", "app", "mcp", "schedule"]),
  by: By,
}) {}
export class CaseStatusChanged extends Domain.Event("CaseStatusChanged", {
  ...scope,
  from: Status,
  to: Status,
  by: By,
}) {}
export class CaseAssigned extends Domain.Event("CaseAssigned", {
  ...scope,
  assigneeIds: Schema.Array(UserId),
  by: By,
}) {}
export class ApprovalRequested extends Domain.Event("ApprovalRequested", {
  ...scope,
  approvalId: ApprovalId,
  level: Schema.Literals(["tool", "field", "completion"]),
  target: Schema.String,
}) {}
export class ApprovalDecided extends Domain.Event("ApprovalDecided", {
  ...scope,
  approvalId: ApprovalId,
  decision: Schema.Literals(["approved", "rejected"]),
  by: By,
}) {}
