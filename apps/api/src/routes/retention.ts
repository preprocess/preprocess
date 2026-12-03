// Retention (spec 16a): the organization's periods. An Owner deleting one
// closed case by hand is DELETE /cases/{id}, in the cases routes. The
// settings screen waits for its design (PLAT-44).

import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { withOrg } from "@preprocess/db/client";
import type { Tx } from "@preprocess/db/client";
import { MIN_RETENTION_DAYS } from "@preprocess/db/schema/retention";
import type { RetentionKind } from "@preprocess/db/schema/retention";

import { trackEvent } from "../analytics.ts";
import type { OrgVariables } from "../caller.ts";
import { ApiError } from "../cases.ts";
import type { Env } from "../env.ts";
import { readRetention, setRetention } from "../retention.ts";

// Each period as retention_changed names it.
const SETTINGS = {
  cases: "cases",
  documents: "documents",
  runCapture: "run_capture",
  runLogs: "run_logs",
} as const satisfies Record<RetentionKind, string>;

const OrgParam = z.object({ org: z.string() });

const json = <T extends z.ZodType>(schema: T, description: string) => ({
  content: { "application/json": { schema } },
  description,
});

const ErrorBody = z
  .object({ error: z.object({ code: z.string(), message: z.string() }) })
  .openapi("Error");
const error = (description: string) => json(ErrorBody, description);

const Days = z
  .number()
  .int("A retention period is a whole number of days.")
  .min(
    MIN_RETENTION_DAYS,
    `A retention period is at least ${MIN_RETENTION_DAYS} days.`,
  )
  .max(36_500, "A retention period is at most 36,500 days.")
  .nullable();

const describeDays = (what: string) =>
  `Days ${what} is kept after its case closes; null keeps it forever (the default)`;

const Retention = z
  .object({
    documentsDays: Days.openapi({
      description: describeDays("a case's files"),
    }),
    runCaptureDays: Days.openapi({
      description: describeDays("a case's run capture"),
    }),
    runLogsDays: Days.openapi({
      description: describeDays("a case's run logs"),
    }),
    casesDays: Days.openapi({
      description: describeDays("the whole case"),
    }),
    updatedAt: z.string().nullable(),
  })
  .openapi("Retention");

const RetentionChange = z
  .object({
    documentsDays: Days.optional(),
    runCaptureDays: Days.optional(),
    runLogsDays: Days.optional(),
    casesDays: Days.optional(),
  })
  .strict()
  .openapi("RetentionChange", {
    description: "The periods to change; an absent key keeps its period",
  });

const read = async (tx: Tx, vars: OrgVariables) => {
  const { periods, updatedAt } = await readRetention(tx, vars.org);
  return {
    documentsDays: periods.documents,
    runCaptureDays: periods.runCapture,
    runLogsDays: periods.runLogs,
    casesDays: periods.cases,
    updatedAt: updatedAt?.toISOString() ?? null,
  };
};

export const retentionRoutes = new OpenAPIHono<{
  Bindings: Env;
  Variables: OrgVariables;
}>({
  defaultHook: (result, c) => {
    if (!result.success)
      return c.json(
        {
          error: {
            code: "invalid_request",
            message: result.error.issues
              .map((i) => `${i.path.join(".") || "body"}: ${i.message}`)
              .join("; "),
          },
        },
        400,
      );
  },
})
  .openapi(
    createRoute({
      method: "get",
      path: "/retention",
      tags: ["Settings"],
      summary:
        "How long the organization keeps documents, run capture, run logs and cases",
      request: { params: OrgParam },
      responses: { 200: json(Retention, "The retention periods") },
    }),
    async (c) =>
      c.json(await withOrg(c.env, c.var.org, (tx) => read(tx, c.var)), 200),
  )
  .openapi(
    createRoute({
      method: "put",
      path: "/retention",
      tags: ["Settings"],
      summary: "Change retention periods",
      description:
        "Owners and Admins. Only Owners can shorten a period or end keep-forever; Admins can lengthen one. Each change is audited as retention.updated with its before and after values.",
      request: {
        params: OrgParam,
        body: {
          content: { "application/json": { schema: RetentionChange } },
          required: true,
        },
      },
      responses: {
        200: json(Retention, "The retention periods"),
        400: error("A period is not a whole number of days from 7 to 36,500"),
        403: error("Only Owners shorten a period; members change none"),
      },
    }),
    async (c) => {
      if (c.var.caller.role === "member")
        throw new ApiError(
          403,
          "forbidden",
          "Only Owners and Admins can change retention.",
        );
      const body = c.req.valid("json");
      const { changed, result } = await withOrg(
        c.env,
        c.var.org,
        async (tx) => {
          const changed = await setRetention(tx, c.var, {
            ...(body.documentsDays !== undefined && {
              documents: body.documentsDays,
            }),
            ...(body.runCaptureDays !== undefined && {
              runCapture: body.runCaptureDays,
            }),
            ...(body.runLogsDays !== undefined && {
              runLogs: body.runLogsDays,
            }),
            ...(body.casesDays !== undefined && { cases: body.casesDays }),
          });
          return { changed, result: await read(tx, c.var) };
        },
      );
      for (const change of changed)
        await trackEvent(
          c.env,
          "retention_changed",
          c.var.org,
          c.var.caller.type === "person" ? c.var.caller.userId : null,
          {
            setting: SETTINGS[change.kind],
            days: change.days ?? 0,
            shortened: change.shortened,
          },
        );
      return c.json(result, 200);
    },
  );
