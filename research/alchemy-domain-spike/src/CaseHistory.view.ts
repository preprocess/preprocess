import * as Domain from "@alchemy.run/domain";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { CurrentActor, seesAll, Session } from "./Actor.ts";
import { Case } from "./Case.aggregate.ts";
import { Forbidden } from "./Rejections.ts";

/** A case's own history, every event with who did it: the case room's timeline and its audit trail. */
export class CaseHistory extends Domain.View(
  "CaseHistory",
  {
    from: [Case],
    key: Case,
    middleware: [Session],
    rejects: [Forbidden],
    state: Schema.Struct({
      orgId: Schema.NullOr(Schema.String),
      agentId: Schema.NullOr(Schema.String),
    }),
    initial: { orgId: null, agentId: null },
    evolve: {
      CaseCreated: (_, e) => ({ orgId: e.orgId, agentId: e.agentId }),
      CaseStatusChanged: (v) => v,
      CaseAssigned: (v) => v,
      ApprovalRequested: (v) => v,
      ApprovalDecided: (v) => v,
    },
  },
  { description: "A case's events, oldest first." },
) {}

export const CaseHistoryLive = CaseHistory.toLayer(
  Effect.succeed(
    Effect.fn(function* (_request, state) {
      const actor = yield* CurrentActor;
      if (state === null || state.orgId === null) return;
      const ok =
        actor.orgId === state.orgId &&
        (seesAll(actor) ||
          (actor._tag === "Member" &&
            actor.agents.includes(state.agentId ?? "")));
      if (!ok) return yield* new Forbidden({ reason: "case" });
    }),
  ),
);
