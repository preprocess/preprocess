import * as Domain from "@alchemy.run/domain";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { CurrentActor, seesAll, Session } from "./Actor.ts";
import { Case } from "./Case.aggregate.ts";
import { CaseRowChanged, emitRows, evolveRows, Rows } from "./CaseRow.ts";
import { AgentKey, agentKey } from "./ids.ts";
import { Forbidden } from "./Rejections.ts";

const byAgent = ({ event }: { event: { orgId: string; agentId: string } }) =>
  agentKey(event.orgId, event.agentId);

/**
 * One agent's cases. A view's validate admits or refuses a whole key, so a
 * Member who sees only some agents reads one key per agent they may see.
 */
export class AgentCases extends Domain.View(
  "AgentCases",
  {
    from: [Case],
    key: AgentKey,
    keyOf: {
      CaseCreated: byAgent,
      CaseStatusChanged: byAgent,
      CaseAssigned: byAgent,
      ApprovalRequested: byAgent,
      ApprovalDecided: byAgent,
    },
    middleware: [Session],
    rejects: [Forbidden],
    state: Schema.Struct({ rows: Rows }),
    initial: { rows: {} },
    evolve: {
      CaseCreated: (v, e, ctx) => ({
        rows: evolveRows.CaseCreated(v.rows, e, ctx),
      }),
      CaseStatusChanged: (v, e, ctx) => ({
        rows: evolveRows.CaseStatusChanged(v.rows, e, ctx),
      }),
      CaseAssigned: (v, e, ctx) => ({
        rows: evolveRows.CaseAssigned(v.rows, e, ctx),
      }),
      ApprovalRequested: (v, e, ctx) => ({
        rows: evolveRows.ApprovalRequested(v.rows, e, ctx),
      }),
      ApprovalDecided: (v, e, ctx) => ({
        rows: evolveRows.ApprovalDecided(v.rows, e, ctx),
      }),
    },
    events: [CaseRowChanged],
    emit: emitRows,
  },
  {
    description: "One agent's cases, for people whose groups reach the agent.",
  },
) {}

export const AgentCasesLive = AgentCases.toLayer(
  Effect.succeed(
    Effect.fn(function* (request) {
      const actor = yield* CurrentActor;
      const [orgId, agentId] = request.key.split("/");
      const allowed =
        actor.orgId === orgId &&
        (seesAll(actor) ||
          (actor._tag === "Member" && actor.agents.includes(agentId!)));
      if (!allowed) return yield* new Forbidden({ reason: "agent" });
    }),
  ),
);
