import * as Domain from "@alchemy.run/domain";
import * as Effect from "effect/Effect";
import { agentKey, AgentKey } from "../ids.ts";
import { AgentCaseFeed, CaseRowChanged } from "./AgentCaseFeed.stream.ts";
import { CaseDetail } from "./CaseDetail.view.ts";
import { caseEvents, rowOf } from "./CaseIndex.projection.ts";

/** Appends each case row change to its agent's feed. */
export class CaseFeed extends Domain.Projection(
  "CaseFeed",
  {
    from: [CaseDetail],
    key: AgentKey,
    keyOf: { CaseDetail: ({ state }) => agentKey(state?.orgId ?? "", state?.agentId ?? "") },
    on: [...caseEvents],
    writes: [AgentCaseFeed],
  },
  { description: "Each change to a case row, appended to its agent's feed." },
) {}

export const CaseFeedLive = CaseFeed.toLayer(
  Effect.gen(function* () {
    const feed = yield* AgentCaseFeed;
    return {
      write: Effect.fn(function* (batch) {
        for (const input of batch) {
          if (!input.state || input.state.orgId === "") continue;
          yield* feed.append(input, new CaseRowChanged(rowOf(input.source.id, input.state, input.envelope.seq)));
        }
      }),
      // A deleted case's entries leave the feed; an open list drops the row on reload.
      rewrite: Effect.fn(function* (batch) {
        for (const input of batch) yield* feed.rewrite(input);
      }),
    };
  }),
);
