import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

export class Forbidden extends Domain.Rejection(
  "Forbidden",
  { reason: Schema.String },
  { httpApiStatus: 403 },
) {}
export class NoSuchCase extends Domain.Rejection(
  "NoSuchCase",
  {},
  { httpApiStatus: 404 },
) {}
export class CaseExists extends Domain.Rejection(
  "CaseExists",
  {},
  { httpApiStatus: 409 },
) {}
export class CaseClosed extends Domain.Rejection(
  "CaseClosed",
  { status: Schema.String },
  { httpApiStatus: 409 },
) {}
export class ApprovalNotPending extends Domain.Rejection(
  "ApprovalNotPending",
  {},
  { httpApiStatus: 409 },
) {}
