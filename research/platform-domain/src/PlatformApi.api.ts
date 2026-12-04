import * as Domain from "@alchemy.run/domain";
import { Platform } from "./Platform.model.ts";

/** What the app, the SDK, the CLI and MCP reach. */
export class PlatformApi extends Domain.Api("PlatformApi", {
  model: Platform,
  commands: [
    "OpenCase",
    "PostMessage",
    "ProposeAnswer",
    "EnterAnswer",
    "ConfirmAnswer",
    "RequestApproval",
    "DecideApproval",
    "ChangeStatus",
    "AssignCase",
    "CreateOrg",
    "SetMemberRole",
    "RemoveMember",
    "CreateAgent",
    "RenameAgent",
    "PauseAgent",
    "ResumeAgent",
  ],
  views: ["CaseDetail", "CaseThread"],
  streams: ["AgentCaseFeed"],
  queries: ["CasesList", "Inbox", "CaseCounts"],
}) {}
