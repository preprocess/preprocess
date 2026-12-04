import * as Domain from "@alchemy.run/domain";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { CurrentActor, seesAgent, Session } from "../Actor.ts";
import { AgentKey } from "../ids.ts";
import { Forbidden } from "../Rejections.ts";
import { Status } from "./Case.events.ts";

/** One case row as it is after a change: what an open list applies. */
export class CaseRowChanged extends Domain.Event("CaseRowChanged", {
  caseId: Schema.String,
  orgId: Schema.String,
  agentId: Schema.String,
  title: Schema.String,
  status: Status,
  assignees: Schema.Array(Schema.String),
  pendingApprovals: Schema.Number,
  messages: Schema.Number,
  lastMessage: Schema.NullOr(Schema.String),
  updatedAt: Schema.Number,
  version: Schema.Number,
}) {}

/**
 * Every change to one agent's case rows, in order: what keeps an open list
 * live. A person watches the feed of each agent their groups reach.
 */
export class AgentCaseFeed extends Domain.Stream(
  "AgentCaseFeed",
  { key: AgentKey, entries: [CaseRowChanged], middleware: [Session], rejects: [Forbidden] },
  { description: "Changes to one agent's cases, row by row." },
) {}

export const AgentCaseFeedLive = AgentCaseFeed.toLayer(
  Effect.succeed(
    Effect.fn(function* (_request, latest) {
      if (latest === null || latest === undefined) return;
      const row = latest.event;
      if (!seesAgent(yield* CurrentActor, row.orgId, row.agentId)) return yield* new Forbidden({ reason: "agent" });
    }),
  ),
);
