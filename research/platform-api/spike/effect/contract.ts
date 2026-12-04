// Effect 4.2 HttpApi: the contract is data (HttpApi value) built from Effect
// Schema; server, client and OpenAPI all read it.

import { Context, Effect, Schema } from "effect";
import { HttpApi, HttpApiEndpoint, HttpApiGroup, HttpApiSchema, OpenApi } from "effect/http-api";

// Our own per-endpoint metadata, as typed annotations.
export class Scope extends Context.Service<Scope, string>()("preprocess/Scope") {}
export class PersonOnly extends Context.Service<PersonOnly, boolean>()("preprocess/PersonOnly") {}
export type McpHint = { readOnly?: true; destructive?: true; idempotent?: true; longRunning?: string } | false;
export class Mcp extends Context.Service<Mcp, McpHint>()("preprocess/Mcp") {}

export const CaseStatus = Schema.Literals(["queued", "running", "needs_review", "needs_group", "completed", "failed", "cancelled"]).annotate({ identifier: "CaseStatus" });
export const CaseSummary = Schema.Struct({
  id: Schema.String,
  agent: Schema.String,
  status: CaseStatus,
  title: Schema.String,
  assignees: Schema.Array(Schema.String),
  waitingOn: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  updatedAt: Schema.String,
}).annotate({ identifier: "CaseSummary" });
export const Answer = Schema.Struct({
  path: Schema.String,
  value: Schema.Unknown,
  source: Schema.Literals(["agent", "human"]),
  confirmed: Schema.Boolean,
  stale: Schema.Boolean,
}).annotate({ identifier: "Answer" });
export const Approval = Schema.Struct({
  id: Schema.String,
  level: Schema.Literals(["completion", "value", "tool"]),
  target: Schema.NullOr(Schema.String),
  group: Schema.NullOr(Schema.String),
  status: Schema.Literals(["pending", "approved", "rejected"]),
}).annotate({ identifier: "Approval" });
export const Case = Schema.Struct({
  ...CaseSummary.fields,
  answers: Schema.Array(Answer),
  approvals: Schema.Array(Approval),
  files: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String, size: Schema.Int })),
}).annotate({ identifier: "Case" });
export const Accepted = Schema.Struct({ id: Schema.String, status: Schema.String, statusUrl: Schema.String }).annotate({ identifier: "Accepted" });
export const EvalRun = Schema.Struct({
  id: Schema.String,
  suite: Schema.String,
  status: Schema.Literals(["queued", "running", "passed", "failed"]),
  passed: Schema.Int,
  failed: Schema.Int,
  total: Schema.Int,
}).annotate({ identifier: "EvalRun" });
export const CreateCase = Schema.Struct({
  agent: Schema.String.check(Schema.isPattern(/^[a-z0-9-]+$/u)).annotate({ description: "The agent's slug" }),
  deployment: Schema.optional(Schema.String),
  text: Schema.optional(Schema.String),
  files: Schema.Array(Schema.String).annotate({ default: [] }).pipe(Schema.withDecodingDefault(Effect.succeed([] as readonly string[]))),
  input: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  priority: Schema.optional(Schema.Int.annotate({ description: "Deprecated: ignored.", deprecated: true } as never)),
}).annotate({ identifier: "CreateCase" });
export const EditAnswers = Schema.Struct({
  changes: Schema.Array(Schema.Struct({ path: Schema.String, value: Schema.Unknown })).check(Schema.isBetweenLength(1, 5000)),
}).annotate({ identifier: "EditAnswers" });

// HttpApi picks an error's status by the first error schema that encodes it,
// so each body carries its own code literal to stay distinguishable.
const ErrorBody = <C extends string>(status: number, identifier: string, code: C) =>
  Schema.Struct({ error: Schema.Struct({ code: Schema.Literal(code), message: Schema.String }) })
    .annotate({ identifier })
    .pipe(HttpApiSchema.status(status));
export const InvalidRequest = ErrorBody(400, "InvalidRequest", "invalid_request");
export const Forbidden = ErrorBody(403, "Forbidden", "forbidden");
export const NotFound = ErrorBody(404, "NotFound", "not_found");
export const Conflict = ErrorBody(409, "Conflict", "conflict");
const errors = [InvalidRequest, Forbidden, NotFound] as const;

const Org = { org: Schema.String };

const cases = HttpApiGroup.make("cases")
  .add(
    HttpApiEndpoint.get("listCases", "/orgs/:org/cases", {
      params: Org,
      query: {
        agent: Schema.optional(Schema.String),
        status: Schema.optional(CaseStatus),
        assignee: Schema.optional(Schema.String),
        group: Schema.optional(Schema.String),
        cursor: Schema.optional(Schema.String),
        limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 500 }))),
      },
      success: Schema.Struct({ items: Schema.Array(CaseSummary), nextCursor: Schema.NullOr(Schema.String) }),
      error: errors,
    })
      .annotate(OpenApi.Summary, "List cases, newest first")
      .annotate(Scope, "cases:read").annotate(Mcp, { readOnly: true }),
  )
  .add(
    HttpApiEndpoint.get("getCase", "/orgs/:org/cases/:id", {
      params: { ...Org, id: Schema.String }, success: Case, error: errors,
    })
      .annotate(OpenApi.Summary, "A case with its answers")
      .annotate(Scope, "cases:read").annotate(Mcp, { readOnly: true }),
  )
  .add(
    HttpApiEndpoint.post("createCase", "/orgs/:org/cases", {
      params: Org,
      headers: { "idempotency-key": Schema.optional(Schema.String.check(Schema.isMaxLength(255))) },
      payload: CreateCase,
      success: Accepted.pipe(HttpApiSchema.status(202)),
      error: [...errors, Conflict],
    })
      .annotate(OpenApi.Summary, "Start a case")
      .annotate(Scope, "cases:write").annotate(Mcp, { idempotent: true }),
  )
  .add(
    HttpApiEndpoint.patch("editAnswers", "/orgs/:org/cases/:id/answers", {
      params: { ...Org, id: Schema.String },
      payload: EditAnswers,
      success: Schema.Struct({ stale: Schema.Array(Schema.String) }),
      error: errors,
    })
      .annotate(OpenApi.Summary, "Edit answers")
      .annotate(Scope, "cases:write").annotate(Mcp, { idempotent: true }),
  )
  .add(
    HttpApiEndpoint.post("approveApproval", "/orgs/:org/cases/:id/approvals/:approval/approve", {
      params: { ...Org, id: Schema.String, approval: Schema.String },
      payload: Schema.Struct({ note: Schema.optional(Schema.String) }),
      success: Approval,
      error: errors,
    })
      .annotate(OpenApi.Summary, "Approve what the agent's code asked a person to approve")
      .annotate(Scope, "approvals:decide").annotate(PersonOnly, true).annotate(Mcp, false),
  )
  .add(
    HttpApiEndpoint.post("cancelCase", "/orgs/:org/cases/:id/cancel", {
      params: { ...Org, id: Schema.String }, success: CaseSummary, error: errors,
    })
      .annotate(OpenApi.Summary, "Cancel a case")
      .annotate(Scope, "cases:write").annotate(Mcp, { destructive: true }),
  )
  .add(
    HttpApiEndpoint.delete("deleteCase", "/orgs/:org/cases/:id", {
      params: { ...Org, id: Schema.String }, success: HttpApiSchema.NoContent, error: errors,
    })
      .annotate(OpenApi.Summary, "Delete a case and everything in it")
      .annotate(Scope, "cases:delete").annotate(Mcp, { destructive: true, idempotent: true }),
  );

const evals = HttpApiGroup.make("evals")
  .add(
    HttpApiEndpoint.post("runEvalSuite", "/orgs/:org/eval-suites/:suite/runs", {
      params: { ...Org, suite: Schema.String }, success: Accepted.pipe(HttpApiSchema.status(202)), error: errors,
    })
      .annotate(OpenApi.Summary, "Run an eval suite")
      .annotate(Scope, "evals:run").annotate(Mcp, { longRunning: "getEvalRun" }),
  )
  .add(
    HttpApiEndpoint.get("getEvalRun", "/orgs/:org/eval-runs/:run", {
      params: { ...Org, run: Schema.String }, success: EvalRun, error: errors,
    })
      .annotate(OpenApi.Summary, "An eval run's progress")
      .annotate(Scope, "evals:read").annotate(Mcp, { readOnly: true }),
  );

const deployments = HttpApiGroup.make("deployments").add(
  HttpApiEndpoint.post("promoteDeployment", "/orgs/:org/agents/:agent/deployments/:deployment/promote", {
    params: { ...Org, agent: Schema.String, deployment: Schema.String },
    success: Schema.Struct({ agent: Schema.String, deployment: Schema.String, production: Schema.Boolean }),
    error: errors,
  })
    .annotate(OpenApi.Summary, "Make a deployment the agent's production deployment")
    .annotate(Scope, "deployments:write").annotate(Mcp, { destructive: true }),
);

export class Api extends HttpApi.make("preprocess")
  .add(cases)
  .add(evals)
  .add(deployments)
  .prefix("/v1")
  .annotate(OpenApi.Title, "Preprocess API (sample)")
  .annotate(OpenApi.Version, "1")
  .annotate(OpenApi.Transform, (spec) => {
    spec.components.schemas.CreateCase.properties.priority.deprecated = true;
    return spec;
  }) {}
