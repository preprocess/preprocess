import * as Domain from "@alchemy.run/domain";
import * as Layer from "effect/Layer";
import { AgentCases, AgentCasesLive } from "./AgentCases.view.ts";
import { Case } from "./Case.aggregate.ts";
import { CaseHistory, CaseHistoryLive } from "./CaseHistory.view.ts";
import { OrgCases, OrgCasesLive } from "./OrgCases.view.ts";

export class Cases extends Domain.Model("Cases", {
  aggregates: [Case],
  views: [OrgCases, AgentCases, CaseHistory],
}) {}

export const CasesHandlers = Layer.mergeAll(
  OrgCasesLive,
  AgentCasesLive,
  CaseHistoryLive,
);
