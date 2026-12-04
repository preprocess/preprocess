import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";
import { Session } from "../Actor.ts";
import { ApprovalId, CaseId, OrgId, UserId } from "../ids.ts";
import {
  AnswerLocked,
  ApprovalNotPending,
  CaseClosed,
  CaseExists,
  Forbidden,
  NoSuchAnswer,
  NoSuchCase,
  NotApprover,
  WrongActor,
} from "../Rejections.ts";
import {
  AnswerConfirmed,
  AnswerEntered,
  AnswerProposed,
  ApprovalDecided,
  ApprovalRequested,
  CaseAssigned,
  CaseOpened,
  Decision,
  Level,
  MessagePosted,
  Status,
  StatusChanged,
} from "./Case.events.ts";

export class OpenCase extends Domain.Command(
  "OpenCase",
  {
    middleware: [Session],
    input: { caseId: CaseId, orgId: OrgId, agentId: Schema.String, title: Schema.String },
    events: [CaseOpened],
    rejects: [CaseExists, Forbidden],
  },
  { description: "Open a case for an agent." },
) {}

export class PostMessage extends Domain.Command(
  "PostMessage",
  {
    middleware: [Session],
    input: { caseId: CaseId, text: Schema.String },
    events: [MessagePosted],
    rejects: [NoSuchCase, Forbidden],
  },
  { description: "Post a message to a case's thread." },
) {}

export class ProposeAnswer extends Domain.Command(
  "ProposeAnswer",
  {
    middleware: [Session],
    input: { caseId: CaseId, field: Schema.String, value: Schema.String },
    events: [AnswerProposed],
    rejects: [NoSuchCase, Forbidden, WrongActor, CaseClosed, AnswerLocked],
  },
  { description: "The agent's answer for a field. Refused once a person entered or confirmed it." },
) {}

export class EnterAnswer extends Domain.Command(
  "EnterAnswer",
  {
    middleware: [Session],
    input: { caseId: CaseId, field: Schema.String, value: Schema.String },
    events: [AnswerEntered],
    rejects: [NoSuchCase, Forbidden, WrongActor, CaseClosed],
  },
  { description: "A person enters an answer for a field." },
) {}

export class ConfirmAnswer extends Domain.Command(
  "ConfirmAnswer",
  {
    middleware: [Session],
    input: { caseId: CaseId, field: Schema.String },
    events: [AnswerConfirmed],
    rejects: [NoSuchCase, Forbidden, WrongActor, CaseClosed, NoSuchAnswer],
  },
  { description: "A person confirms the answer a field holds." },
) {}

export class RequestApproval extends Domain.Command(
  "RequestApproval",
  {
    middleware: [Session],
    input: { caseId: CaseId, approvalId: ApprovalId, level: Level, target: Schema.String },
    events: [ApprovalRequested, StatusChanged],
    rejects: [NoSuchCase, Forbidden, WrongActor, CaseClosed],
  },
  { description: "The agent asks a person to approve a tool call, a field or completion." },
) {}

export class DecideApproval extends Domain.Command(
  "DecideApproval",
  {
    middleware: [Session],
    input: { caseId: CaseId, approvalId: ApprovalId, decision: Decision },
    events: [ApprovalDecided, StatusChanged],
    rejects: [NoSuchCase, Forbidden, NotApprover, ApprovalNotPending],
  },
  { description: "A person approves or rejects. Agents and viewers may not." },
) {}

export class ChangeStatus extends Domain.Command(
  "ChangeStatus",
  {
    middleware: [Session],
    input: { caseId: CaseId, to: Status },
    events: [StatusChanged],
    rejects: [NoSuchCase, Forbidden, CaseClosed],
  },
  { description: "Move a case to another status." },
) {}

export class AssignCase extends Domain.Command(
  "AssignCase",
  {
    middleware: [Session],
    input: { caseId: CaseId, assignees: Schema.Array(UserId) },
    events: [CaseAssigned],
    rejects: [NoSuchCase, Forbidden, WrongActor],
  },
  { description: "Replace a case's assignees." },
) {}
