import * as Domain from "@alchemy.run/domain";
import * as Effect from "effect/Effect";
import {
  AnswerConfirmed,
  AnswerEntered,
  AnswerProposed,
  ApprovalDecided,
  ApprovalRequested,
  CaseAssigned,
  CaseOpened,
  MessagePosted,
  StatusChanged,
} from "./Case.events.ts";
import { Case } from "./Case.aggregate.ts";
import { CaseDetail, type CaseSummary } from "./CaseDetail.view.ts";
import { type CaseRow, CaseStore } from "./CaseStore.ts";

export const rowOf = (caseId: string, s: CaseSummary, version: number): CaseRow => ({
  caseId,
  orgId: s.orgId,
  agentId: s.agentId,
  title: s.title,
  status: s.status,
  assignees: s.assignees,
  pendingApprovals: s.pending.length,
  messages: s.messages,
  lastMessage: s.lastMessage,
  updatedAt: s.updatedAt,
  version,
});

export const caseEvents = [
  CaseOpened,
  MessagePosted,
  AnswerProposed,
  AnswerEntered,
  AnswerConfirmed,
  ApprovalRequested,
  ApprovalDecided,
  StatusChanged,
  CaseAssigned,
] as const;

/** Every case as one row of a table we own (D1), for the lists, the inbox and the counts. */
export class CaseIndex extends Domain.Projection(
  "CaseIndex",
  { from: [CaseDetail], key: Case, on: [...caseEvents] },
  { description: "Each case as a row of the cases table." },
) {}

export const CaseIndexLive = CaseIndex.toLayer(
  Effect.gen(function* () {
    const store = yield* CaseStore;
    return {
      // Only the last input of a batch matters: it carries the case as it is now.
      write: Effect.fn(function* (batch) {
        const last = batch[batch.length - 1];
        if (!last?.state || last.state.orgId === "") return;
        yield* store.upsert([rowOf(last.key.id, last.state, last.envelope.seq)]);
      }),
      rewrite: Effect.fn(function* (batch) {
        for (const input of batch) {
          if (input.after === undefined || !input.state || input.state.orgId === "") {
            yield* store.remove([input.key.id]);
          } else {
            yield* store.upsert([rowOf(input.key.id, input.state, input.envelope.seq)]);
          }
        }
      }),
    };
  }),
  { version: 2 },
);
