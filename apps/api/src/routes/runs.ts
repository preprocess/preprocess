// Observability's runs (PRE-186): the runs index across the organization or
// an agent, its health, a run's trace, and a case's runs. Owners, Admins and
// the Developers group.

import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";

import type { OrgVariables } from "../caller.ts";
import type { Env } from "../env.ts";
import {
  caseRunIds,
  listRuns,
  readTrace,
  RUN_STATUSES,
  runHealth,
} from "../runs.ts";

const OrgParam = z.object({ org: z.string() });

const json = <T extends z.ZodType>(schema: T, description: string) => ({
  content: { "application/json": { schema } },
  description,
});

const ErrorBody = z
  .object({ error: z.object({ code: z.string(), message: z.string() }) })
  .openapi("Error");
const error = (description: string) => json(ErrorBody, description);

const csv = z
  .string()
  .optional()
  .transform((v) => (v ? v.split(",").filter(Boolean) : []));

const Filters = z.object({
  agent: z.string().optional().openapi({ description: "Agent id or slug" }),
  deployment: z.string().optional(),
  status: csv.pipe(z.array(z.enum(RUN_STATUSES))).openapi({
    description: "Statuses, comma-separated; default all",
  }),
  from: z.string().datetime().optional().openapi({
    description: "Runs started at or after this time",
  }),
  to: z.string().datetime().optional().openapi({
    description: "Runs started before this time",
  }),
  search: z.string().max(200).optional().openapi({
    description:
      "Part of a case title, or the start of a run, case or trace id",
  }),
});

const Run = z
  .object({
    id: z.string(),
    number: z.number(),
    caseId: z.string(),
    caseTitle: z.string().nullable(),
    agentId: z.string(),
    agentSlug: z.string(),
    deploymentId: z.string(),
    status: z.enum(RUN_STATUSES),
    startedAt: z.string(),
    endedAt: z.string().nullable(),
    durationMs: z.number(),
    costMicroUsd: z.number(),
    traceId: z.string().openapi({
      description: "The case's OpenTelemetry trace id, which export uses",
    }),
  })
  .openapi("Run");

const Step = z
  .object({
    id: z.string(),
    parentId: z.string().nullable(),
    kind: z.enum([
      "run",
      "ocr",
      "model",
      "tool",
      "mcp",
      "decide",
      "approval",
      "answer",
      "error",
    ]),
    name: z.string(),
    startMs: z.number(),
    durationMs: z.number().nullable(),
    status: z.enum(["passed", "failed", "waiting"]),
    error: z.string().nullable(),
    retry: z.number().nullable(),
    tokensIn: z.number().nullable(),
    tokensOut: z.number().nullable(),
    costMicroUsd: z.number().nullable(),
    stopReason: z.string().nullable(),
    server: z.string().nullable(),
    input: z.string().nullable(),
    output: z.string().nullable(),
  })
  .openapi("TraceStep");

export const runRoutes = new OpenAPIHono<{
  Bindings: Env;
  Variables: OrgVariables;
}>()
  .openapi(
    createRoute({
      method: "get",
      path: "/runs",
      tags: ["Observability"],
      summary:
        "Runs across the organization, newest first (Developers, Admins)",
      request: {
        params: OrgParam,
        query: Filters.extend({
          cursor: z.string().optional(),
          limit: z.coerce.number().int().min(1).max(200).default(50),
        }),
      },
      responses: {
        200: json(
          z.object({ items: z.array(Run), cursor: z.string().nullable() }),
          "One page of runs",
        ),
        400: error("A bad cursor or filter"),
        403: error("Not a Developer, Admin or Owner"),
      },
    }),
    async (c) => {
      const q = c.req.valid("query");
      return c.json(await listRuns(c.env, c.var, q, q), 200);
    },
  )
  .openapi(
    createRoute({
      method: "get",
      path: "/runs/health",
      tags: ["Observability"],
      summary: "How the filtered runs went (Developers, Admins)",
      request: { params: OrgParam, query: Filters },
      responses: {
        200: json(
          z.object({
            runs: z.number(),
            failed: z.number(),
            medianMs: z.number().nullable(),
            p95Ms: z.number().nullable(),
            costMicroUsd: z.number(),
          }),
          "Counts, duration percentiles of ended runs, and cost",
        ),
        403: error("Not a Developer, Admin or Owner"),
      },
    }),
    async (c) =>
      c.json(await runHealth(c.env, c.var, c.req.valid("query")), 200),
  )
  .openapi(
    createRoute({
      method: "get",
      path: "/runs/{id}",
      tags: ["Observability"],
      summary: "A run and its trace (Developers, Admins)",
      description:
        "Steps are derived from the case's run capture: model calls, tool and MCP calls, decide, OCR, answers, approvals and errors, nested by what called them. steps is null when retention deleted the capture (purgedAt).",
      request: { params: OrgParam.extend({ id: z.string() }) },
      responses: {
        200: json(
          z.object({
            run: Run.extend({ runs: z.number() }),
            purgedAt: z.string().nullable(),
            steps: z.array(Step).nullable(),
          }),
          "The run and its steps",
        ),
        403: error("Not a Developer, Admin or Owner"),
        404: error("No such run"),
      },
    }),
    async (c) =>
      c.json(await readTrace(c.env, c.var, c.req.valid("param").id), 200),
  )
  .openapi(
    createRoute({
      method: "get",
      path: "/cases/{id}/runs",
      tags: ["Observability"],
      summary: "A case's runs, oldest first (Developers, Admins)",
      request: { params: OrgParam.extend({ id: z.string() }) },
      responses: {
        200: json(
          z.object({
            items: z.array(
              z.object({
                id: z.string(),
                number: z.number(),
                status: z.enum([...RUN_STATUSES, "queued"]),
              }),
            ),
          }),
          "The runs",
        ),
        403: error("Not a Developer, Admin or Owner"),
        404: error("No such case"),
      },
    }),
    async (c) =>
      c.json(
        { items: await caseRunIds(c.env, c.var, c.req.valid("param").id) },
        200,
      ),
  );
