import * as Domain from "@alchemy.run/domain";
import * as Layer from "effect/Layer";
import { Agent } from "./Agent/Agent.aggregate.ts";
import { AgentCaseFeed, AgentCaseFeedLive } from "./Case/AgentCaseFeed.stream.ts";
import { Case } from "./Case/Case.aggregate.ts";
import { CaseDetail, CaseDetailLive } from "./Case/CaseDetail.view.ts";
import { CaseFeed, CaseFeedLive } from "./Case/CaseFeed.projection.ts";
import { CaseIndex, CaseIndexLive } from "./Case/CaseIndex.projection.ts";
import { CaseCounts, CaseCountsLive, CasesList, CasesListLive, Inbox, InboxLive } from "./Case/Cases.queries.ts";
import { CaseThread, CaseThreadLive } from "./Case/CaseThread.view.ts";
import { DeleteCase } from "./Case/DeleteCase.rewrite.ts";
import { Org } from "./Org/Org.aggregate.ts";

/** Preprocess's platform as a Domain: an aggregate per case, agent and org. */
export class Platform extends Domain.Model("Platform", {
  aggregates: [Case, Agent, Org],
  views: [CaseDetail, CaseThread],
  projections: [CaseIndex, CaseFeed],
  streams: [AgentCaseFeed],
  rewrites: [DeleteCase],
  queries: [CasesList, Inbox, CaseCounts],
}) {}

/** Who may read each key, the projections and the queries. Requires a CaseStore. */
export const PlatformHandlers = Layer.mergeAll(
  CaseDetailLive,
  CaseThreadLive,
  AgentCaseFeedLive,
  CaseIndexLive,
  CaseFeedLive,
  CasesListLive,
  InboxLive,
  CaseCountsLive,
);
