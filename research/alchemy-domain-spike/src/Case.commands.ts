import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";
import { Session } from "./Actor.ts";
import {
  ApprovalDecided,
  ApprovalRequested,
  CaseAssigned,
  CaseCreated,
  CaseStatusChanged,
  Status,
} from "./Case.events.ts";
import { ApprovalId, CaseId, OrgId, UserId } from "./ids.ts";
import {
  ApprovalNotPending,
  CaseClosed,
  CaseExists,
  Forbidden,
  NoSuchCase,
} from "./Rejections.ts";

/** Open a case for an agent. */
export class CreateCase extends Domain.Command("CreateCase", {
  middleware: [Session],
  input: {
    caseId: CaseId,
    orgId: OrgId,
    agentId: Schema.String,
    title: Schema.NullOr(Schema.String),
    source: Schema.Literals(["api", "app", "mcp", "schedule"]),
  },
  events: [CaseCreated],
  rejects: [CaseExists, Forbidden],
}) {}

/** Move a case to another status; the runtime sends most of these. */
export class ChangeStatus extends Domain.Command("ChangeStatus", {
  middleware: [Session],
  input: { caseId: CaseId, to: Status },
  events: [CaseStatusChanged],
  rejects: [NoSuchCase, Forbidden, CaseClosed],
}) {}

/** Replace a case's assignees. */
export class AssignCase extends Domain.Command("AssignCase", {
  middleware: [Session],
  input: { caseId: CaseId, assigneeIds: Schema.Array(UserId) },
  events: [CaseAssigned],
  rejects: [NoSuchCase, Forbidden],
}) {}

/** The runtime asks a person to approve a tool call, a field or completion. */
export class RequestApproval extends Domain.Command("RequestApproval", {
  middleware: [Session],
  input: {
    caseId: CaseId,
    approvalId: ApprovalId,
    level: Schema.Literals(["tool", "field", "completion"]),
    target: Schema.String,
  },
  events: [ApprovalRequested, CaseStatusChanged],
  rejects: [NoSuchCase, Forbidden, CaseClosed],
}) {}

/** A person approves or rejects. */
export class DecideApproval extends Domain.Command("DecideApproval", {
  middleware: [Session],
  input: {
    caseId: CaseId,
    approvalId: ApprovalId,
    decision: Schema.Literals(["approved", "rejected"]),
  },
  events: [ApprovalDecided, CaseStatusChanged],
  rejects: [NoSuchCase, Forbidden, ApprovalNotPending],
}) {}
