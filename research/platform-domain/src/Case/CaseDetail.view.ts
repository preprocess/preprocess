import * as Domain from "@alchemy.run/domain";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { CurrentActor, seesAgent, Session } from "../Actor.ts";
import { UserId } from "../ids.ts";
import { Forbidden } from "../Rejections.ts";
import { Answer, Case } from "./Case.aggregate.ts";
import { Level, Status } from "./Case.events.ts";

export const CaseSummary = Schema.Struct({
  orgId: Schema.String,
  agentId: Schema.String,
  title: Schema.String,
  status: Status,
  assignees: Schema.Array(UserId),
  answers: Schema.Record(Schema.String, Answer),
  pending: Schema.Array(Schema.Struct({ approvalId: Schema.String, level: Level, target: Schema.String })),
  messages: Schema.Number,
  lastMessage: Schema.NullOr(Schema.String),
  updatedAt: Schema.Number,
});
export type CaseSummary = typeof CaseSummary.Type;

const touch = (s: CaseSummary, at: DateTime.Utc): CaseSummary => ({ ...s, updatedAt: DateTime.toEpochMillis(at) });

/**
 * One case as its page shows it: header, answers and pending approvals. Its
 * `events` are the case's history (the audit trail of the case page).
 */
export class CaseDetail extends Domain.View(
  "CaseDetail",
  {
    from: [Case],
    key: Case,
    middleware: [Session],
    rejects: [Forbidden],
    state: CaseSummary,
    initial: {
      orgId: "",
      agentId: "",
      title: "",
      status: "queued",
      assignees: [],
      answers: {},
      pending: [],
      messages: 0,
      lastMessage: null,
      updatedAt: 0,
    },
    evolve: {
      CaseOpened: (s, e, { at }) => touch({ ...s, orgId: e.orgId, agentId: e.agentId, title: e.title }, at),
      MessagePosted: (s, e, { at }) =>
        touch({ ...s, messages: s.messages + 1, lastMessage: e.text.slice(0, 140) }, at),
      AnswerProposed: (s, e, { at }) =>
        touch({ ...s, answers: { ...s.answers, [e.field]: { value: e.value, source: "agent", confirmed: false } } }, at),
      AnswerEntered: (s, e, { at }) =>
        touch({ ...s, answers: { ...s.answers, [e.field]: { value: e.value, source: "person", confirmed: false } } }, at),
      AnswerConfirmed: (s, e, { at }) => {
        const answer = s.answers[e.field];
        return answer ? touch({ ...s, answers: { ...s.answers, [e.field]: { ...answer, confirmed: true } } }, at) : s;
      },
      ApprovalRequested: (s, e, { at }) =>
        touch({ ...s, pending: [...s.pending, { approvalId: e.approvalId, level: e.level, target: e.target }] }, at),
      ApprovalDecided: (s, e, { at }) =>
        touch({ ...s, pending: s.pending.filter((p) => p.approvalId !== e.approvalId) }, at),
      StatusChanged: (s, e, { at }) => touch({ ...s, status: e.to }, at),
      CaseAssigned: (s, e, { at }) => touch({ ...s, assignees: e.assignees }, at),
    },
  },
  { description: "A case: its header, answers and pending approvals. Its events are the case's history." },
) {}

/** A case not opened yet reads as empty; one whose agent the caller can't see is refused. */
export const CaseDetailLive = CaseDetail.toLayer(
  Effect.succeed(
    Effect.fn(function* (_request, state) {
      if (state === null || state.orgId === "") return;
      if (!seesAgent(yield* CurrentActor, state.orgId, state.agentId)) return yield* new Forbidden({ reason: "case" });
    }),
  ),
);
