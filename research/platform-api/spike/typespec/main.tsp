// The sample in TypeSpec: a contract language that emits OpenAPI. It has no
// runtime, so server validation, MCP metadata and clients come from the
// emitted document (or an emitter we'd write).

import "@typespec/http";
import "@typespec/openapi";
import "@typespec/openapi3";
using Http;
using OpenAPI;

@service(#{ title: "Preprocess API (sample)" })
@server("/v1", "API")
@useAuth(BearerAuth)
namespace Preprocess;

enum CaseStatus { queued, running, needs_review, needs_group, completed, failed, cancelled }
model CaseSummary { id: string; agent: string; status: CaseStatus; title: string; assignees: string[]; waitingOn: string | null; createdAt: utcDateTime; updatedAt: utcDateTime; }
model Answer { path: string; value: unknown; source: "agent" | "human"; confirmed: boolean; stale: boolean; }
model Approval { id: string; level: "completion" | "value" | "tool"; target: string | null; group: string | null; status: "pending" | "approved" | "rejected"; }
model Case { ...CaseSummary; answers: Answer[]; approvals: Approval[]; files: { id: string; name: string; size: int64 }[]; }
model Accepted { id: string; status: string; statusUrl: string; }
model EvalRun { id: string; suite: string; status: "queued" | "running" | "passed" | "failed"; passed: int32; failed: int32; total: int32; }
model CreateCase {
  @doc("The agent's slug") @pattern("^[a-z0-9-]+$") agent: string;
  deployment?: string; text?: string; files?: string[] = #[]; input?: Record<unknown>;
  #deprecated "Ignored."
  priority?: int32;
}
model ErrorBody { error: { code: string; message: string } }
@error model Invalid { @statusCode _: 400; ...ErrorBody }
@error model Forbidden { @statusCode _: 403; ...ErrorBody }
@error model NotFound { @statusCode _: 404; ...ErrorBody }
@error model Conflict { @statusCode _: 409; ...ErrorBody }
alias Errors = Invalid | Forbidden | NotFound;

// Our per-operation metadata as typed decorators would need a TypeSpec
// library (JS); extension() keeps it in the document instead.
@route("/orgs/{org}")
namespace Cases {
  @extension("x-scope", "cases:read") @extension("x-mcp", #{ readOnly: true })
  @summary("List cases, newest first") @get @route("/cases")
  op listCases(@path org: string, @query agent?: string, @query status?: CaseStatus, @query assignee?: string, @query group?: string, @query cursor?: string, @query @minValue(1) @maxValue(500) limit?: int32): { items: CaseSummary[]; nextCursor: string | null } | Errors;

  @extension("x-scope", "cases:read") @extension("x-mcp", #{ readOnly: true })
  @summary("A case with its answers") @get @route("/cases/{id}")
  op getCase(@path org: string, @path id: string): Case | Errors;

  @extension("x-scope", "cases:write") @extension("x-mcp", #{ idempotent: true })
  @summary("Start a case") @post @route("/cases")
  op createCase(@path org: string, @header("Idempotency-Key") @maxLength(255) idempotencyKey?: string, @body body: CreateCase): { @statusCode _: 202; @body body: Accepted } | Errors | Conflict;

  @extension("x-scope", "cases:write") @extension("x-mcp", #{ idempotent: true })
  @summary("Edit answers") @patch(#{ implicitOptionality: false }) @route("/cases/{id}/answers")
  op editAnswers(@path org: string, @path id: string, @body body: { @minItems(1) @maxItems(5000) changes: { path: string; value: unknown }[] }): { stale: string[] } | Errors;

  @extension("x-scope", "approvals:decide") @extension("x-actor", "person") @extension("x-mcp", false)
  @summary("Approve what the agent's code asked a person to approve") @post @route("/cases/{id}/approvals/{approval}/approve")
  op approveApproval(@path org: string, @path id: string, @path approval: string, @body body: { note?: string }): Approval | Errors;

  @extension("x-scope", "cases:write") @extension("x-mcp", #{ destructive: true })
  @summary("Cancel a case") @post @route("/cases/{id}/cancel")
  op cancelCase(@path org: string, @path id: string): CaseSummary | Errors;

  @extension("x-scope", "cases:delete") @extension("x-mcp", #{ destructive: true, idempotent: true })
  @summary("Delete a case and everything in it") @delete @route("/cases/{id}")
  op deleteCase(@path org: string, @path id: string): NoContentResponse | Errors;

  @extension("x-scope", "evals:run") @extension("x-mcp", #{ longRunning: "getEvalRun" })
  @summary("Run an eval suite") @post @route("/eval-suites/{suite}/runs")
  op runEvalSuite(@path org: string, @path suite: string): { @statusCode _: 202; @body body: Accepted } | Errors;

  @extension("x-scope", "evals:read") @extension("x-mcp", #{ readOnly: true })
  @summary("An eval run's progress") @get @route("/eval-runs/{run}")
  op getEvalRun(@path org: string, @path run: string): EvalRun | Errors;

  @extension("x-scope", "deployments:write") @extension("x-mcp", #{ destructive: true })
  @summary("Make a deployment the agent's production deployment") @post @route("/agents/{agent}/deployments/{deployment}/promote")
  op promoteDeployment(@path org: string, @path agent: string, @path deployment: string): { agent: string; deployment: string; production: boolean } | Errors;
}
