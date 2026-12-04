import * as Domain from "@alchemy.run/domain";
import * as Effect from "effect/Effect";
import * as HashMap from "effect/HashMap";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { type Actor, byOf, CurrentActor, seesAgent } from "../Actor.ts";
import { CaseId, OrgId, UserId } from "../ids.ts";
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
  AssignCase,
  ChangeStatus,
  ConfirmAnswer,
  DecideApproval,
  EnterAnswer,
  OpenCase,
  PostMessage,
  ProposeAnswer,
  RequestApproval,
} from "./Case.commands.ts";
import {
  AnswerConfirmed,
  AnswerEntered,
  AnswerProposed,
  ApprovalDecided,
  ApprovalRequested,
  CaseAssigned,
  CaseOpened,
  Level,
  MessagePosted,
  Status,
  StatusChanged,
  TERMINAL,
} from "./Case.events.ts";

export const Answer = Schema.Struct({
  value: Schema.String,
  source: Schema.Literals(["agent", "person"]),
  confirmed: Schema.Boolean,
});
export type Answer = typeof Answer.Type;
export const Approval = Schema.Struct({
  level: Level,
  target: Schema.String,
  status: Schema.Literals(["pending", "approved", "rejected"]),
});

const Open = Schema.TaggedStruct("Open", {
  orgId: OrgId,
  agentId: Schema.String,
  title: Schema.String,
  status: Status,
  assignees: Schema.Array(UserId),
  answers: Schema.HashMap(Schema.String, Answer),
  approvals: Schema.HashMap(Schema.String, Approval),
  messages: Schema.Int,
});
type Open = typeof Open.Type;
export const CaseState = Schema.Union([Schema.TaggedStruct("None", {}), Open]);
export type CaseState = typeof CaseState.Type;

const isPerson = (actor: Actor) => actor._tag === "Person";
const mayEdit = (actor: Actor) => actor._tag === "Person" && actor.role !== "viewer";
/** An answer an agent may no longer change: a person's, or one a person confirmed. */
const isLocked = (answer: Answer) => answer.source === "person" || answer.confirmed;
const locked = (answer: Option.Option<Answer>) => Option.isSome(answer) && isLocked(answer.value);
const same = (a: Answer, b: Answer) => a.value === b.value && a.source === b.source && a.confirmed === b.confirmed;

/** The open case, if the current actor may see its agent; anyone else is told it doesn't exist. */
const visible = Effect.fn(function* (s: CaseState) {
  if (s._tag !== "Open") return yield* new NoSuchCase();
  const actor = yield* CurrentActor;
  if (!seesAgent(actor, s.orgId, s.agentId)) return yield* new NoSuchCase();
  return { open: s, actor };
});
const notClosed = (open: Open) =>
  TERMINAL.includes(open.status) ? new CaseClosed({ status: open.status }) : undefined;

/**
 * One case. Tenant isolation and group visibility are checked in every
 * decide; the transitions are what Verify proves over every state and actor.
 */
export class Case extends Domain.Aggregate("Case", {
  id: CaseId,
  state: CaseState,
  initial: { _tag: "None" },
  transitions: {
    /** No agent command changes an answer a person entered or confirmed. */
    AnAgentNeverChangesAPersonsAnswer: Effect.fn(function* ({ before, after }) {
      if (before._tag !== "Open" || after._tag !== "Open") return true;
      if ((yield* CurrentActor)._tag !== "Agent") return true;
      return HashMap.every(
        before.answers,
        (was, field) =>
          !isLocked(was) || (HashMap.has(after.answers, field) && same(HashMap.getUnsafe(after.answers, field), was)),
      );
    }),
    /** Only a person who may edit decides an approval: never a viewer, never an agent. */
    OnlyAnEditorDecidesAnApproval: Effect.fn(function* ({ before, after }) {
      if (before._tag !== "Open" || after._tag !== "Open") return true;
      const decided = HashMap.some(
        before.approvals,
        (was, id) =>
          was.status === "pending" &&
          !(HashMap.has(after.approvals, id) && HashMap.getUnsafe(after.approvals, id).status === "pending"),
      );
      return !decided || mayEdit(yield* CurrentActor);
    }),
    AClosedCaseStaysClosed: ({ before, after }) =>
      before._tag !== "Open" ||
      !TERMINAL.includes(before.status) ||
      (after._tag === "Open" && TERMINAL.includes(after.status)),
  },
  commands: [
    OpenCase,
    PostMessage,
    ProposeAnswer,
    EnterAnswer,
    ConfirmAnswer,
    RequestApproval,
    DecideApproval,
    ChangeStatus,
    AssignCase,
  ],
  keyOf: (command) => command.caseId,
  decide: {
    OpenCase: Effect.fn(function* (s, cmd) {
      if (s._tag !== "None") return yield* new CaseExists();
      const actor = yield* CurrentActor;
      if (!seesAgent(actor, cmd.orgId, cmd.agentId)) return yield* new Forbidden({ reason: "agent" });
      return [new CaseOpened({ orgId: cmd.orgId, agentId: cmd.agentId, title: cmd.title, by: byOf(actor) })];
    }),
    PostMessage: Effect.fn(function* (s, cmd) {
      const { actor } = yield* visible(s);
      return [new MessagePosted({ by: byOf(actor), text: cmd.text })];
    }),
    ProposeAnswer: Effect.fn(function* (s, cmd) {
      const { open, actor } = yield* visible(s);
      if (actor._tag !== "Agent") return yield* new WrongActor({ expected: "agent" });
      const closed = notClosed(open);
      if (closed) return yield* closed;
      if (locked(HashMap.get(open.answers, cmd.field))) return yield* new AnswerLocked({ field: cmd.field });
      return [new AnswerProposed({ field: cmd.field, value: cmd.value })];
    }),
    EnterAnswer: Effect.fn(function* (s, cmd) {
      const { open, actor } = yield* visible(s);
      if (!mayEdit(actor)) return yield* new WrongActor({ expected: "person" });
      const closed = notClosed(open);
      if (closed) return yield* closed;
      return [new AnswerEntered({ field: cmd.field, value: cmd.value, by: byOf(actor) })];
    }),
    ConfirmAnswer: Effect.fn(function* (s, cmd) {
      const { open, actor } = yield* visible(s);
      if (!mayEdit(actor)) return yield* new WrongActor({ expected: "person" });
      const closed = notClosed(open);
      if (closed) return yield* closed;
      if (!HashMap.has(open.answers, cmd.field)) return yield* new NoSuchAnswer({ field: cmd.field });
      return [new AnswerConfirmed({ field: cmd.field, by: byOf(actor) })];
    }),
    RequestApproval: Effect.fn(function* (s, cmd) {
      const { open, actor } = yield* visible(s);
      if (actor._tag !== "Agent") return yield* new WrongActor({ expected: "agent" });
      const closed = notClosed(open);
      if (closed) return yield* closed;
      return [
        new ApprovalRequested({ approvalId: cmd.approvalId, level: cmd.level, target: cmd.target }),
        ...(open.status === "waiting"
          ? []
          : [new StatusChanged({ from: open.status, to: "waiting", by: byOf(actor) })]),
      ];
    }),
    DecideApproval: Effect.fn(function* (s, cmd) {
      const { open, actor } = yield* visible(s);
      if (!mayEdit(actor)) return yield* new NotApprover();
      const approval = HashMap.get(open.approvals, cmd.approvalId);
      if (Option.isNone(approval) || approval.value.status !== "pending") return yield* new ApprovalNotPending();
      const stillPending = HashMap.some(
        open.approvals,
        (other, id) => id !== cmd.approvalId && other.status === "pending",
      );
      return [
        new ApprovalDecided({ approvalId: cmd.approvalId, decision: cmd.decision, by: byOf(actor) }),
        ...(!stillPending && open.status === "waiting"
          ? [new StatusChanged({ from: "waiting", to: "running", by: byOf(actor) })]
          : []),
      ];
    }),
    ChangeStatus: Effect.fn(function* (s, cmd) {
      const { open, actor } = yield* visible(s);
      const closed = notClosed(open);
      if (closed) return yield* closed;
      if (open.status === cmd.to) return [];
      return [new StatusChanged({ from: open.status, to: cmd.to, by: byOf(actor) })];
    }),
    AssignCase: Effect.fn(function* (s, cmd) {
      const { actor } = yield* visible(s);
      if (!mayEdit(actor)) return yield* new WrongActor({ expected: "person" });
      return [new CaseAssigned({ assignees: cmd.assignees, by: byOf(actor) })];
    }),
  },
  evolve: {
    CaseOpened: (_, e) => ({
      _tag: "Open" as const,
      orgId: e.orgId,
      agentId: e.agentId,
      title: e.title,
      status: "queued" as const,
      assignees: [],
      answers: HashMap.empty(),
      approvals: HashMap.empty(),
      messages: 0,
    }),
    MessagePosted: (s) => (s._tag === "Open" ? { ...s, messages: s.messages + 1 } : s),
    AnswerProposed: (s, e) =>
      s._tag === "Open"
        ? { ...s, answers: HashMap.set(s.answers, e.field, { value: e.value, source: "agent" as const, confirmed: false }) }
        : s,
    AnswerEntered: (s, e) =>
      s._tag === "Open"
        ? { ...s, answers: HashMap.set(s.answers, e.field, { value: e.value, source: "person" as const, confirmed: false }) }
        : s,
    AnswerConfirmed: (s, e) =>
      s._tag === "Open" ? { ...s, answers: HashMap.modify(s.answers, e.field, (a) => ({ ...a, confirmed: true })) } : s,
    ApprovalRequested: (s, e) =>
      s._tag === "Open"
        ? { ...s, approvals: HashMap.set(s.approvals, e.approvalId, { level: e.level, target: e.target, status: "pending" as const }) }
        : s,
    ApprovalDecided: (s, e) =>
      s._tag === "Open"
        ? { ...s, approvals: HashMap.modify(s.approvals, e.approvalId, (a) => ({ ...a, status: e.decision })) }
        : s,
    StatusChanged: (s, e) => (s._tag === "Open" ? { ...s, status: e.to } : s),
    CaseAssigned: (s, e) => (s._tag === "Open" ? { ...s, assignees: e.assignees } : s),
  },
}) {}
