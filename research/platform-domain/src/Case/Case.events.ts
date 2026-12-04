import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";
import { By } from "../Actor.ts";
import { ApprovalId, OrgId, UserId } from "../ids.ts";

export const Status = Schema.Literals(["queued", "running", "waiting", "completed", "failed", "cancelled"]);
export type Status = typeof Status.Type;
export const TERMINAL: ReadonlyArray<Status> = ["completed", "failed", "cancelled"];
export const Level = Schema.Literals(["tool", "field", "completion"]);
export const Decision = Schema.Literals(["approved", "rejected"]);

export class CaseOpened extends Domain.Event("CaseOpened", {
  orgId: OrgId,
  agentId: Schema.String,
  title: Schema.String,
  by: By,
}) {}
/** A message in the case's thread, from a person, the agent or the platform. */
export class MessagePosted extends Domain.Event("MessagePosted", { by: By, text: Schema.String }) {}
/** The agent's answer for a field; never over a person's or a confirmed one. */
export class AnswerProposed extends Domain.Event("AnswerProposed", {
  field: Schema.String,
  value: Schema.String,
}) {}
/** A person typed an answer. */
export class AnswerEntered extends Domain.Event("AnswerEntered", {
  field: Schema.String,
  value: Schema.String,
  by: By,
}) {}
/** A person confirmed the answer a field holds. */
export class AnswerConfirmed extends Domain.Event("AnswerConfirmed", { field: Schema.String, by: By }) {}
export class ApprovalRequested extends Domain.Event("ApprovalRequested", {
  approvalId: ApprovalId,
  level: Level,
  target: Schema.String,
}) {}
export class ApprovalDecided extends Domain.Event("ApprovalDecided", {
  approvalId: ApprovalId,
  decision: Decision,
  by: By,
}) {}
export class StatusChanged extends Domain.Event("StatusChanged", { from: Status, to: Status, by: By }) {}
export class CaseAssigned extends Domain.Event("CaseAssigned", { assignees: Schema.Array(UserId), by: By }) {}
