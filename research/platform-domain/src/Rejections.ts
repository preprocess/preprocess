import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

export class Forbidden extends Domain.Rejection("Forbidden", { reason: Schema.String }, { httpApiStatus: 403 }) {}
export class NoSuchCase extends Domain.Rejection("NoSuchCase", {}, { httpApiStatus: 404 }) {}
export class CaseExists extends Domain.Rejection("CaseExists", {}, { httpApiStatus: 409 }) {}
export class CaseClosed extends Domain.Rejection("CaseClosed", { status: Schema.String }, { httpApiStatus: 409 }) {}
/** An agent tried to change an answer a person entered or confirmed. */
export class AnswerLocked extends Domain.Rejection("AnswerLocked", { field: Schema.String }, { httpApiStatus: 409 }) {}
export class NoSuchAnswer extends Domain.Rejection("NoSuchAnswer", { field: Schema.String }, { httpApiStatus: 404 }) {}
export class ApprovalNotPending extends Domain.Rejection("ApprovalNotPending", {}, { httpApiStatus: 409 }) {}
/** Only a person who may edit (not a viewer, not an agent) decides an approval. */
export class NotApprover extends Domain.Rejection("NotApprover", {}, { httpApiStatus: 403 }) {}
/** The command is for another kind of actor (an agent-only or person-only command). */
export class WrongActor extends Domain.Rejection("WrongActor", { expected: Schema.String }, { httpApiStatus: 403 }) {}
export class OrgExists extends Domain.Rejection("OrgExists", {}, { httpApiStatus: 409 }) {}
export class NoSuchOrg extends Domain.Rejection("NoSuchOrg", {}, { httpApiStatus: 404 }) {}
export class AgentExists extends Domain.Rejection("AgentExists", {}, { httpApiStatus: 409 }) {}
export class NoSuchAgent extends Domain.Rejection("NoSuchAgent", {}, { httpApiStatus: 404 }) {}
