// Contract-first with oRPC: the contract is a plain value (no server code),
// importable by the MIT SDK, the CLI, the MCP server and the API Worker.

import { oc } from "@orpc/contract";
import { JSON_SCHEMA_REGISTRY } from "@orpc/zod/zod4";
import { z } from "zod";

export type Meta = {
  scope: string;
  actor?: "person";
  mcp: { readOnly?: true; destructive?: true; idempotent?: true; longRunning?: string } | false;
};

export const CaseStatus = z.enum(["queued", "running", "needs_review", "needs_group", "completed", "failed", "cancelled"]);
export const CaseSummary = z.object({
  id: z.string(),
  agent: z.string(),
  status: CaseStatus,
  title: z.string(),
  assignees: z.array(z.string()),
  waitingOn: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export const Answer = z.object({
  path: z.string(),
  value: z.unknown(),
  source: z.enum(["agent", "human"]),
  confirmed: z.boolean(),
  stale: z.boolean(),
});
export const Approval = z.object({
  id: z.string(),
  level: z.enum(["completion", "value", "tool"]),
  target: z.string().nullable(),
  group: z.string().nullable(),
  status: z.enum(["pending", "approved", "rejected"]),
});
export const Case = CaseSummary.extend({
  answers: z.array(Answer),
  approvals: z.array(Approval),
  files: z.array(z.object({ id: z.string(), name: z.string(), size: z.number().int() })),
});
export const Accepted = z.object({ id: z.string(), status: z.string(), statusUrl: z.string() });
export const EvalRun = z.object({
  id: z.string(),
  suite: z.string(),
  status: z.enum(["queued", "running", "passed", "failed"]),
  passed: z.number().int(),
  failed: z.number().int(),
  total: z.number().int(),
});
export const CreateCase = z.object({
  agent: z.string().regex(/^[a-z0-9-]+$/).meta({ description: "The agent's slug" }),
  deployment: z.string().optional(),
  text: z.string().optional(),
  files: z.array(z.string()).default([]),
  input: z.record(z.string(), z.unknown()).optional(),
  priority: z.number().int().optional().meta({ deprecated: true, description: "Deprecated: ignored." }),
});
// @orpc/zod 1.17.3 copies only title/description/examples from zod's meta
// (dist/zod4/index.mjs:653-659), so `deprecated` needs its own entry.
JSON_SCHEMA_REGISTRY.add(CreateCase.shape.priority, { type: "integer", deprecated: true, description: "Deprecated: ignored." });
export const EditAnswers = z.object({
  changes: z.array(z.object({ path: z.string(), value: z.unknown() })).min(1).max(5000),
});
const Org = z.object({ org: z.string() });
const CaseParam = Org.extend({ id: z.string() });

const base = oc.$meta<Meta>({ scope: "", mcp: false }).errors({
  BAD_REQUEST: { status: 400, message: "Invalid request" },
  FORBIDDEN: { status: 403, message: "Forbidden" },
  NOT_FOUND: { status: 404, message: "Not found" },
  RATE_LIMITED: { status: 429, message: "Rate limited" },
});
const detailed = { inputStructure: "detailed" } as const;

export const contract = {
  cases: {
    list: base
      .meta({ scope: "cases:read", mcp: { readOnly: true } })
      .route({ ...detailed, method: "GET", path: "/orgs/{org}/cases", operationId: "listCases", tags: ["Cases"], summary: "List cases, newest first" })
      .input(z.object({
        params: Org,
        query: z.object({
          agent: z.string().optional(),
          status: CaseStatus.optional(),
          assignee: z.string().optional(),
          group: z.string().optional(),
          cursor: z.string().optional(),
          limit: z.coerce.number().int().min(1).max(500).optional(),
        }),
      }))
      .output(z.object({ items: z.array(CaseSummary), nextCursor: z.string().nullable() })),
    get: base
      .meta({ scope: "cases:read", mcp: { readOnly: true } })
      .route({ ...detailed, method: "GET", path: "/orgs/{org}/cases/{id}", operationId: "getCase", tags: ["Cases"], summary: "A case with its answers" })
      .input(z.object({ params: CaseParam }))
      .output(Case),
    create: base
      .meta({ scope: "cases:write", mcp: { idempotent: true } })
      .route({ ...detailed, method: "POST", path: "/orgs/{org}/cases", operationId: "createCase", tags: ["Cases"], summary: "Start a case", successStatus: 202 })
      .errors({ IDEMPOTENCY_CONFLICT: { status: 409, message: "Idempotency key reused with a different body" } })
      .input(z.object({
        params: Org,
        headers: z.object({ "idempotency-key": z.string().max(255).optional() }),
        body: CreateCase,
      }))
      .output(Accepted),
    editAnswers: base
      .meta({ scope: "cases:write", mcp: { idempotent: true } })
      .route({ ...detailed, method: "PATCH", path: "/orgs/{org}/cases/{id}/answers", operationId: "editAnswers", tags: ["Cases"], summary: "Edit answers" })
      .input(z.object({ params: CaseParam, body: EditAnswers }))
      .output(z.object({ stale: z.array(z.string()) })),
    approve: base
      .meta({ scope: "approvals:decide", actor: "person", mcp: false })
      .route({ ...detailed, method: "POST", path: "/orgs/{org}/cases/{id}/approvals/{approval}/approve", operationId: "approveApproval", tags: ["Cases"], summary: "Approve what the agent's code asked a person to approve" })
      .input(z.object({ params: CaseParam.extend({ approval: z.string() }), body: z.object({ note: z.string().optional() }) }))
      .output(Approval),
    cancel: base
      .meta({ scope: "cases:write", mcp: { destructive: true } })
      .route({ ...detailed, method: "POST", path: "/orgs/{org}/cases/{id}/cancel", operationId: "cancelCase", tags: ["Cases"], summary: "Cancel a case" })
      .input(z.object({ params: CaseParam }))
      .output(CaseSummary),
    delete: base
      .meta({ scope: "cases:delete", mcp: { destructive: true, idempotent: true } })
      .route({ ...detailed, method: "DELETE", path: "/orgs/{org}/cases/{id}", operationId: "deleteCase", tags: ["Cases"], summary: "Delete a case and everything in it", successStatus: 204 })
      .input(z.object({ params: CaseParam }))
      .output(z.void()),
  },
  evals: {
    run: base
      .meta({ scope: "evals:run", mcp: { longRunning: "getEvalRun" } })
      .route({ ...detailed, method: "POST", path: "/orgs/{org}/eval-suites/{suite}/runs", operationId: "runEvalSuite", tags: ["Evals"], summary: "Run an eval suite", successStatus: 202 })
      .input(z.object({ params: Org.extend({ suite: z.string() }) }))
      .output(Accepted),
    getRun: base
      .meta({ scope: "evals:read", mcp: { readOnly: true } })
      .route({ ...detailed, method: "GET", path: "/orgs/{org}/eval-runs/{run}", operationId: "getEvalRun", tags: ["Evals"], summary: "An eval run's progress" })
      .input(z.object({ params: Org.extend({ run: z.string() }) }))
      .output(EvalRun),
  },
  deployments: {
    promote: base
      .meta({ scope: "deployments:write", mcp: { destructive: true } })
      .route({ ...detailed, method: "POST", path: "/orgs/{org}/agents/{agent}/deployments/{deployment}/promote", operationId: "promoteDeployment", tags: ["Deployments"], summary: "Make a deployment the agent's production deployment" })
      .input(z.object({ params: Org.extend({ agent: z.string(), deployment: z.string() }) }))
      .output(z.object({ agent: z.string(), deployment: z.string(), production: z.boolean() })),
  },
};

const Event = <T extends z.ZodRawShape>(type: string, data: T) =>
  z.object({ id: z.string(), type: z.literal(type), createdAt: z.string(), data: z.object(data) });
export const webhooks = {
  "case.completed": Event("case.completed", { case: CaseSummary }),
  "case.failed": Event("case.failed", { case: CaseSummary }),
  "case.needs_group": Event("case.needs_group", { case: CaseSummary, group: z.string() }),
};
