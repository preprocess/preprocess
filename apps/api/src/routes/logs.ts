// Run logs (design doc 09, spec 12). Anyone who can see a case reads its
// logs; the logs across an agent's cases and deployments, and across the
// organization, are for Developers and for Owners and Admins.

import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { withOrg } from "@preprocess/db/client";
import { cases } from "@preprocess/db/schema/cases";
import { logSummaries } from "@preprocess/db/schema/logs";
import { LEVELS } from "@preprocess/logs";
import { and, eq } from "drizzle-orm";

import { agentRole, canSeeCase } from "../access.ts";
import type { OrgVariables } from "../caller.ts";
import { ApiError } from "../cases.ts";
import type { Env } from "../env.ts";
import { fullRecord, indexedRow, queryIndex } from "../log-index.ts";
import { logStore } from "../logs.ts";
import { runAt, runsOfCases } from "../runs.ts";

const OrgParam = z.object({ org: z.string() });

const json = <T extends z.ZodType>(schema: T, description: string) => ({
  content: { "application/json": { schema } },
  description,
});

const Filters = z.object({
  level: z.enum(LEVELS).optional(),
  search: z.string().max(200).optional(),
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
  cursor: z.string().max(26).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});

const Log = z
  .object({
    id: z.string(),
    at: z.string(),
    agentId: z.string().nullable(),
    deploymentId: z.string().nullable(),
    caseId: z.string().nullable(),
    source: z.enum(["platform", "agent"]),
    level: z.enum(LEVELS),
    kind: z.string(),
    message: z.string(),
    durationMs: z.number().nullable(),
    traceId: z.string().nullable(),
    spanId: z.string().nullable(),
    runId: z.string().nullable().openapi({
      description: "The run of the case the record belongs to, if any",
    }),
    error: z
      .object({
        message: z.string(),
        why: z.string().optional(),
        fix: z.string().optional(),
        status: z.number().optional(),
      })
      .nullable(),
    data: z.record(z.string(), z.unknown()),
    dataTruncated: z.boolean().optional().openapi({
      description:
        "true when data was too large to list; GET /logs/{id} returns it whole",
    }),
  })
  .openapi("Log");

const Summary = z
  .object({
    events: z.number(),
    errors: z.number(),
    warnings: z.number(),
    lastError: z
      .object({ at: z.string(), kind: z.string(), message: z.string() })
      .nullable(),
    firstAt: z.string(),
    lastAt: z.string(),
  })
  .openapi("LogSummary");

const LogPage = z
  .object({
    logs: z.array(Log),
    cursor: z.string().nullable(),
    summary: Summary.nullable().openapi({
      description: "Totals for the case or deployment filtered on, if any",
    }),
  })
  .openapi("LogPage");

const page = async (
  env: Env,
  vars: OrgVariables,
  q: z.infer<typeof Filters> & {
    agents?: boolean | undefined;
    agentId?: string | undefined;
    deploymentId?: string | undefined;
    caseId?: string | undefined;
  },
) => {
  const subject = q.caseId
    ? ({ kind: "case", id: q.caseId } as const)
    : q.deploymentId
      ? ({ kind: "deployment", id: q.deploymentId } as const)
      : null;
  const [result, summary] = await Promise.all([
    queryIndex(env, { ...q, organizationId: vars.org }).then(
      (indexed) =>
        indexed ?? logStore(env).query({ ...q, organizationId: vars.org }),
    ),
    subject
      ? withOrg(env, vars.org, async (tx) => {
          const [row] = await tx
            .select()
            .from(logSummaries)
            .where(
              and(
                eq(logSummaries.subjectKind, subject.kind),
                eq(logSummaries.subjectId, subject.id),
              ),
            );
          return row ?? null;
        })
      : null,
  ]);
  const caseIds = [
    ...new Set(result.records.flatMap((r) => (r.caseId ? [r.caseId] : []))),
  ];
  const runs = await withOrg(env, vars.org, (tx) => runsOfCases(tx, caseIds));
  return {
    logs: result.records.map(({ organizationId: _org, data, ...r }) => ({
      ...r,
      runId: r.caseId ? runAt(runs.get(r.caseId), r.at) : null,
      data: JSON.parse(data) as Record<string, unknown>,
    })),
    cursor: result.cursor,
    summary: summary && {
      events: summary.events,
      errors: summary.errors,
      warnings: summary.warnings,
      lastError: summary.lastError,
      firstAt: summary.firstAt.toISOString(),
      lastAt: summary.lastAt.toISOString(),
    },
  };
};

export const logRoutes = new OpenAPIHono<{
  Bindings: Env;
  Variables: OrgVariables;
}>()
  .openapi(
    createRoute({
      method: "get",
      path: "/logs",
      tags: ["Logs"],
      summary: "Search run logs",
      description:
        "Across the organization for Owners, Admins and Developers; filtered on an agent, also for Developers. Seven days by default, at most 31.",
      request: {
        params: OrgParam,
        query: Filters.extend({
          agent: z.string().optional(),
          agents: z.enum(["true", "false"]).optional().openapi({
            description:
              "true: only records from agents' runs, leaving out the API's own records such as requests",
          }),
          deployment: z.string().optional(),
          case: z.string().optional(),
        }),
      },
      responses: { 200: json(LogPage, "Newest first") },
    }),
    async (c) => {
      const q = c.req.valid("query");
      const caller = c.var.caller;
      // An unknown agent id gives a person Developers' role only.
      const role = await withOrg(c.env, c.var.org, (tx) =>
        agentRole(tx, caller, q.agent ?? ""),
      );
      if (
        caller.role !== "owner" &&
        caller.role !== "admin" &&
        role !== "manage"
      )
        throw new ApiError(
          403,
          "forbidden",
          "Logs across cases are for Developers, Owners and Admins.",
        );
      return c.json(
        await page(c.env, c.var, {
          ...q,
          agents: q.agents === "true",
          agentId: q.agent,
          deploymentId: q.deployment,
          caseId: q.case,
        }),
        200,
      );
    },
  )
  .openapi(
    createRoute({
      method: "get",
      path: "/logs/{id}",
      tags: ["Logs"],
      summary: "One run log record whole",
      description:
        "For a record listed with dataTruncated, from the last eight days. For whoever may read the logs it was listed in.",
      request: { params: OrgParam.extend({ id: z.string().max(26) }) },
      responses: {
        200: json(Log, "The record with all its data"),
        404: json(z.object({}), "No such record"),
      },
    }),
    async (c) => {
      const { id } = c.req.valid("param");
      const caller = c.var.caller;
      const found = await withOrg(c.env, c.var.org, async (tx) => {
        const row = await indexedRow(tx, id);
        if (!row) return null;
        return { ...row, role: await agentRole(tx, caller, row.agentId) };
      });
      const allowed =
        found &&
        (caller.role === "owner" ||
          caller.role === "admin" ||
          found.role === "manage" ||
          (found.caseId !== null && canSeeCase(caller, found.role)));
      const record = allowed ? await fullRecord(c.env, c.var.org, found) : null;
      if (!record) throw new ApiError(404, "not_found", "No such log record.");
      const { organizationId: _org, data, ...r } = record;
      const runs = r.caseId
        ? await withOrg(c.env, c.var.org, (tx) => runsOfCases(tx, [r.caseId!]))
        : null;
      return c.json(
        {
          ...r,
          runId: r.caseId ? runAt(runs?.get(r.caseId), r.at) : null,
          data: JSON.parse(data) as Record<string, unknown>,
        },
        200,
      );
    },
  )
  .openapi(
    createRoute({
      method: "get",
      path: "/cases/{id}/logs",
      tags: ["Logs"],
      summary: "A case's run logs",
      request: {
        params: OrgParam.extend({ id: z.string() }),
        query: Filters,
      },
      responses: {
        200: json(LogPage, "Newest first"),
        404: json(z.object({}), "No such case"),
      },
    }),
    async (c) => {
      const { id } = c.req.valid("param");
      const found = await withOrg(c.env, c.var.org, async (tx) => {
        const [row] = await tx
          .select({ agentId: cases.agentId, createdAt: cases.createdAt })
          .from(cases)
          .where(eq(cases.id, id));
        if (!row) return null;
        return { ...row, role: await agentRole(tx, c.var.caller, row.agentId) };
      });
      if (!found || !canSeeCase(c.var.caller, found.role))
        throw new ApiError(404, "not_found", "No such case.");
      const q = c.req.valid("query");
      return c.json(
        await page(c.env, c.var, {
          ...q,
          // A minute's margin for clock skew between Postgres and Workers.
          from:
            q.from ??
            new Date(found.createdAt.getTime() - 60_000).toISOString(),
          agentId: found.agentId,
          caseId: id,
        }),
        200,
      );
    },
  );
