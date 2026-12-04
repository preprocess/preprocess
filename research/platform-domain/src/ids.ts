import * as Schema from "effect/Schema";

export const OrgId = Schema.String.pipe(Schema.brand("OrgId"));
export type OrgId = typeof OrgId.Type;
/** Case ids are global (one Durable Object per case), so they carry the org: "<orgId>.<n>". */
export const CaseId = Schema.String.pipe(Schema.brand("CaseId"));
export type CaseId = typeof CaseId.Type;
export const UserId = Schema.String.pipe(Schema.brand("UserId"));
export type UserId = typeof UserId.Type;
export const ApprovalId = Schema.String.pipe(Schema.brand("ApprovalId"));
export type ApprovalId = typeof ApprovalId.Type;
/** "<orgId>/<agentId>": agent ids are unique per org, so the key carries the org. */
export const AgentKey = Schema.String.pipe(Schema.brand("AgentKey"));
export type AgentKey = typeof AgentKey.Type;

export const agentKey = (orgId: string, agentId: string) => AgentKey.make(`${orgId}/${agentId}`);
