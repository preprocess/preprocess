import * as Domain from "@alchemy.run/domain";
import { Cases } from "./Cases.model.ts";

/** What the app, the SDK, the CLI and MCP reach. */
export class CasesApi extends Domain.Api("CasesApi", {
  model: Cases,
  commands: [
    "CreateCase",
    "ChangeStatus",
    "AssignCase",
    "RequestApproval",
    "DecideApproval",
  ],
  views: ["OrgCases", "AgentCases", "CaseHistory"],
}) {}
