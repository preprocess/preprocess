// Today's stack: Hono + @hono/zod-openapi. Routes and schemas are declared
// together; the OpenAPI document is produced from the running app.

import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import * as stub from "../shared/stub.ts";

type Vars = { Variables: { caller: stub.Caller } };

const Error = z
  .object({ error: z.object({ code: z.string(), message: z.string() }) })
  .openapi("Error");
const CaseStatus = z
  .enum(["queued", "running", "needs_review", "needs_group", "completed", "failed", "cancelled"])
  .openapi("CaseStatus");
const CaseSummary = z
  .object({
    id: z.string(),
    agent: z.string(),
    status: CaseStatus,
    title: z.string(),
    assignees: z.array(z.string()),
    waitingOn: z.string().nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .openapi("CaseSummary");
const Answer = z
  .object({
    path: z.string(),
    value: z.unknown(),
    source: z.enum(["agent", "human"]),
    confirmed: z.boolean(),
    stale: z.boolean(),
  })
  .openapi("Answer");
const Approval = z
  .object({
    id: z.string(),
    level: z.enum(["completion", "value", "tool"]),
    target: z.string().nullable(),
    group: z.string().nullable(),
    status: z.enum(["pending", "approved", "rejected"]),
  })
  .openapi("Approval");
const Case = CaseSummary.extend({
  answers: z.array(Answer),
  approvals: z.array(Approval),
  files: z.array(z.object({ id: z.string(), name: z.string(), size: z.number().int() })),
}).openapi("Case");
const Accepted = z
  .object({ id: z.string(), status: z.string(), statusUrl: z.string() })
  .openapi("Accepted");
const EvalRun = z
  .object({
    id: z.string(),
    suite: z.string(),
    status: z.enum(["queued", "running", "passed", "failed"]),
    passed: z.number().int(),
    failed: z.number().int(),
    total: z.number().int(),
  })
  .openapi("EvalRun");
const CreateCase = z
  .object({
    agent: z.string().regex(/^[a-z0-9-]+$/).openapi({ description: "The agent's slug" }),
    deployment: z.string().optional(),
    text: z.string().optional(),
    files: z.array(z.string()).default([]),
    input: z.record(z.string(), z.unknown()).optional(),
    priority: z.number().int().optional().openapi({ deprecated: true, description: "Deprecated: ignored." }),
  })
  .openapi("CreateCase");
const EditAnswers = z
  .object({ changes: z.array(z.object({ path: z.string(), value: z.unknown() })).min(1).max(5000) })
  .openapi("EditAnswers");

const json = <T extends z.ZodType>(schema: T, description: string) => ({
  content: { "application/json": { schema } },
  description,
});
const errors = {
  400: json(Error, "Invalid request"),
  403: json(Error, "Forbidden"),
  404: json(Error, "Not found"),
  429: json(Error, "Rate limited"),
};
const Org = z.object({ org: z.string() });
const CaseParam = Org.extend({ id: z.string() });

// Per-operation metadata the MCP generator and the auth middleware read.
// Carried into the OpenAPI document as x- extensions.
type Meta = {
  "x-scope": string;
  "x-actor"?: "person";
  "x-mcp": { readOnly?: true; destructive?: true; idempotent?: true; longRunning?: string } | false;
};

const route = <R extends Parameters<typeof createRoute>[0]>(r: R & Meta) => createRoute(r);

const listCases = route({
  method: "get", path: "/cases", operationId: "listCases", tags: ["Cases"],
  summary: "List cases, newest first",
  request: {
    params: Org,
    query: z.object({
      agent: z.string().optional(),
      status: CaseStatus.optional(),
      assignee: z.string().optional(),
      group: z.string().optional(),
      cursor: z.string().optional(),
      limit: z.coerce.number().int().min(1).max(500).optional(),
    }),
  },
  responses: { 200: json(z.object({ items: z.array(CaseSummary), nextCursor: z.string().nullable() }), "A page of cases"), ...errors },
  "x-scope": "cases:read", "x-mcp": { readOnly: true },
});
const getCase = route({
  method: "get", path: "/cases/{id}", operationId: "getCase", tags: ["Cases"], summary: "A case with its answers",
  request: { params: CaseParam },
  responses: { 200: json(Case, "The case"), ...errors },
  "x-scope": "cases:read", "x-mcp": { readOnly: true },
});
const createCase = route({
  method: "post", path: "/cases", operationId: "createCase", tags: ["Cases"], summary: "Start a case",
  request: {
    params: Org,
    headers: z.object({ "idempotency-key": z.string().max(255).optional() }),
    body: { content: { "application/json": { schema: CreateCase } }, required: true },
  },
  responses: { 202: json(Accepted, "Queued"), ...errors, 409: json(Error, "Idempotency key reused with a different body") },
  "x-scope": "cases:write", "x-mcp": { idempotent: true },
});
const editAnswers = route({
  method: "patch", path: "/cases/{id}/answers", operationId: "editAnswers", tags: ["Cases"], summary: "Edit answers",
  request: { params: CaseParam, body: { content: { "application/json": { schema: EditAnswers } }, required: true } },
  responses: { 200: json(z.object({ stale: z.array(z.string()) }), "Paths now stale"), ...errors },
  "x-scope": "cases:write", "x-mcp": { idempotent: true },
});
const approveApproval = route({
  method: "post", path: "/cases/{id}/approvals/{approval}/approve", operationId: "approveApproval", tags: ["Cases"],
  summary: "Approve what the agent's code asked a person to approve",
  request: {
    params: CaseParam.extend({ approval: z.string() }),
    body: { content: { "application/json": { schema: z.object({ note: z.string().optional() }) } } },
  },
  responses: { 200: json(Approval, "Approved"), ...errors },
  "x-scope": "approvals:decide", "x-actor": "person", "x-mcp": false,
});
const cancelCase = route({
  method: "post", path: "/cases/{id}/cancel", operationId: "cancelCase", tags: ["Cases"], summary: "Cancel a case",
  request: { params: CaseParam },
  responses: { 200: json(CaseSummary, "Cancelled"), ...errors },
  "x-scope": "cases:write", "x-mcp": { destructive: true },
});
const deleteCase = route({
  method: "delete", path: "/cases/{id}", operationId: "deleteCase", tags: ["Cases"], summary: "Delete a case and everything in it",
  request: { params: CaseParam },
  responses: { 204: { description: "Deleted" }, ...errors },
  "x-scope": "cases:delete", "x-mcp": { destructive: true, idempotent: true },
});
const runEvalSuite = route({
  method: "post", path: "/eval-suites/{suite}/runs", operationId: "runEvalSuite", tags: ["Evals"], summary: "Run an eval suite",
  request: { params: Org.extend({ suite: z.string() }) },
  responses: { 202: json(Accepted, "Queued"), ...errors },
  "x-scope": "evals:run", "x-mcp": { longRunning: "getEvalRun" },
});
const getEvalRun = route({
  method: "get", path: "/eval-runs/{run}", operationId: "getEvalRun", tags: ["Evals"], summary: "An eval run's progress",
  request: { params: Org.extend({ run: z.string() }) },
  responses: { 200: json(EvalRun, "The run"), ...errors },
  "x-scope": "evals:read", "x-mcp": { readOnly: true },
});
const promoteDeployment = route({
  method: "post", path: "/agents/{agent}/deployments/{deployment}/promote", operationId: "promoteDeployment", tags: ["Deployments"],
  summary: "Make a deployment the agent's production deployment",
  request: { params: Org.extend({ agent: z.string(), deployment: z.string() }) },
  responses: { 200: json(z.object({ agent: z.string(), deployment: z.string(), production: z.boolean() }), "Promoted"), ...errors },
  "x-scope": "deployments:write", "x-mcp": { destructive: true },
});

const orgApi = new OpenAPIHono<Vars>({
  defaultHook: (result, c) => {
    if (!result.success)
      return c.json({ error: { code: "invalid_request", message: result.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ") } }, 400);
  },
});
orgApi.use(async (c, next) => {
  const caller = stub.callerFrom(c.req.header("authorization"));
  if (!caller) return c.json({ error: { code: "unauthorized", message: "Sign in first." } }, 401);
  c.set("caller", caller);
  await next();
});
const guard = (c: { var: { caller: stub.Caller } }, op: stub.OperationId) => stub.deny(c.var.caller, op);
const forbidden = (message: string) => ({ error: { code: "forbidden", message } });

orgApi.openapi(listCases, (c) => {
  const no = guard(c, "listCases"); if (no) return c.json(forbidden(no), 403);
  return c.json(stub.listCases(c.req.valid("query")), 200);
});
orgApi.openapi(getCase, (c) => {
  const no = guard(c, "getCase"); if (no) return c.json(forbidden(no), 403);
  return c.json(stub.getCase(c.req.valid("param").id), 200);
});
orgApi.openapi(createCase, (c) => {
  const no = guard(c, "createCase"); if (no) return c.json(forbidden(no), 403);
  return c.json(stub.createCase(c.req.valid("json")), 202);
});
orgApi.openapi(editAnswers, (c) => {
  const no = guard(c, "editAnswers"); if (no) return c.json(forbidden(no), 403);
  return c.json(stub.editAnswers(c.req.valid("json")), 200);
});
orgApi.openapi(approveApproval, (c) => {
  const no = guard(c, "approveApproval"); if (no) return c.json(forbidden(no), 403);
  return c.json(stub.approve(c.req.valid("param").approval), 200);
});
orgApi.openapi(cancelCase, (c) => {
  const no = guard(c, "cancelCase"); if (no) return c.json(forbidden(no), 403);
  return c.json(stub.cancelCase(c.req.valid("param").id), 200);
});
orgApi.openapi(deleteCase, (c) => {
  const no = guard(c, "deleteCase"); if (no) return c.json(forbidden(no), 403);
  return c.body(null, 204);
});
orgApi.openapi(runEvalSuite, (c) => {
  const no = guard(c, "runEvalSuite"); if (no) return c.json(forbidden(no), 403);
  return c.json(stub.runEvalSuite(c.req.valid("param").suite), 202);
});
orgApi.openapi(getEvalRun, (c) => {
  const no = guard(c, "getEvalRun"); if (no) return c.json(forbidden(no), 403);
  return c.json(stub.getEvalRun(c.req.valid("param").run), 200);
});
orgApi.openapi(promoteDeployment, (c) => {
  const no = guard(c, "promoteDeployment"); if (no) return c.json(forbidden(no), 403);
  const p = c.req.valid("param");
  return c.json(stub.promote(p.agent, p.deployment), 200);
});

export const v1 = new OpenAPIHono();
v1.route("/orgs/:org", orgApi);

const Event = (type: string, data: z.ZodObject) =>
  z.object({ id: z.string(), type: z.literal(type), createdAt: z.string(), data });
for (const [name, schema] of [
  ["case.completed", Event("case.completed", z.object({ case: CaseSummary }))],
  ["case.failed", Event("case.failed", z.object({ case: CaseSummary }))],
  ["case.needs_group", Event("case.needs_group", z.object({ case: CaseSummary, group: z.string() }))],
] as const)
  v1.openAPIRegistry.registerWebhook({
    method: "post",
    path: name,
    operationId: `webhook_${name.replace(".", "_")}`,
    request: { body: { content: { "application/json": { schema } } } },
    responses: { 200: { description: "Acknowledge with any 2xx" } },
  });

export const document = () =>
  v1.getOpenAPI31Document({ openapi: "3.1.0", info: { title: "Preprocess API (sample)", version: "1" } });
v1.get("/openapi.json", (c) => c.json(document()));

const app = new OpenAPIHono();
app.route("/v1", v1);
export default app;
