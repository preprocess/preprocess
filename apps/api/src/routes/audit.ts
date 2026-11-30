// The audit log (doc 02): list and verify are free and readable by Owners and
// Admins; export is paid, refused on the free plan, and for Owners only. The
// last verification is kept, so it can be shown without walking the chain.

import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { readAuditEvents, toHex, verifyAuditChain } from "@preprocess/db/audit";
import type { AuditRow } from "@preprocess/db/audit";
import { withOrg } from "@preprocess/db/client";
import { auditEvents, auditVerifications } from "@preprocess/db/schema/audit";
import type { OrgId, Tx } from "@preprocess/db/client";
import { audit } from "@preprocess/db/audit";
import {
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  ilike,
  like,
  lt,
  not,
  or,
} from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { createMiddleware } from "hono/factory";
import { HTTPException } from "hono/http-exception";

import { trackEvent } from "../analytics.ts";
import { checkSignature, manifestKey } from "../audit-anchor.ts";
import type { AuditManifest } from "../audit-anchor.ts";
import { eventBase, requireAdmin } from "../caller.ts";
import type { OrgVariables } from "../caller.ts";
import type { Env } from "../env.ts";
import { ApiError } from "../cases.ts";
import { getPlan } from "../plan.ts";

const OrgParam = z.object({ org: z.string() });

const AuditEvent = z
  .object({
    id: z.string(),
    seq: z.number(),
    occurredAt: z.string(),
    actorType: z.enum(["person", "agent", "api_key", "platform"]),
    actorId: z.string(),
    onBehalfOf: z.string().nullable(),
    action: z.string(),
    targetType: z.string().nullable(),
    targetId: z.string().nullable(),
    caseId: z.string().nullable(),
    requestId: z.string().nullable(),
    ip: z.string().nullable(),
    data: z.record(z.string(), z.unknown()),
    prevHash: z.string(),
    hash: z.string(),
  })
  .openapi("AuditEvent");

const BREAK_REASONS = [
  "hash_mismatch",
  "gap",
  "anchor_mismatch",
  "anchor_missing",
] as const;
type BreakReason = (typeof BREAK_REASONS)[number];

const Verification = z
  .object({
    ok: z.boolean(),
    checkedThroughSeq: z.number(),
    anchorsChecked: z.number(),
    firstBreak: z
      .object({
        seq: z.number(),
        reason: z.enum(BREAK_REASONS),
        day: z.string().nullable().optional().openapi({
          description:
            "The UTC day (YYYY-MM-DD) of the signed manifest or event where the chain breaks",
        }),
      })
      .optional(),
    verifiedAt: z.string().optional().openapi({
      description: "When this verification ran",
    }),
  })
  .openapi("AuditVerification");

type VerificationResult = {
  ok: boolean;
  checkedThroughSeq: number;
  anchorsChecked: number;
  firstBreak?: { seq: number; reason: BreakReason; day?: string | null };
};

// Who acted: the four actor types, with directory sync (SCIM, a platform
// actor) told apart from the rest of the platform.
const ACTOR_TYPES = [
  "person",
  "agent",
  "api_key",
  "platform",
  "directory_sync",
] as const;

// The Action filter's groups, as action prefixes.
const ACTION_GROUPS = {
  organization: [
    "organization.",
    "settings.",
    "api_key.",
    "webhook.",
    "github.",
    "mcp",
    "model_endpoint.",
    "otel_export.",
    "license.",
  ],
  people: ["member.", "invitation.", "group.", "agent.access."],
  deployments: [
    "deployment.",
    "agent.created",
    "agent.archived",
    "eval_run.",
    "eval_suite.",
  ],
  guardrails: ["guardrail."],
  secrets: ["secret."],
  identity: ["sso.", "scim."],
  billing: ["billing."],
  data: [
    "retention.",
    "audit.",
    "capture.",
    "dataset.",
    "case.",
    "feedback.",
    "agent.memory.",
  ],
} as const;
type ActionGroup = keyof typeof ACTION_GROUPS;

const escapeLike = (text: string) => text.replace(/[\\%_]/g, "\\$&");

const directorySync = and(
  eq(auditEvents.actorType, "platform"),
  or(eq(auditEvents.actorId, "scim"), like(auditEvents.actorId, "scim:%")),
)!;

const actorTypeIs = (type: (typeof ACTOR_TYPES)[number]): SQL =>
  type === "directory_sync"
    ? directorySync
    : type === "platform"
      ? and(eq(auditEvents.actorType, "platform"), not(directorySync))!
      : eq(auditEvents.actorType, type);

type Filters = {
  action?: string | undefined;
  actor?: string | undefined;
  caseId?: string | undefined;
  from?: string | undefined;
  to?: string | undefined;
  actorType?: (typeof ACTOR_TYPES)[number] | undefined;
  actionGroup?: ActionGroup | undefined;
  search?: string | undefined;
};

// One page of events past a seq that match the filters, oldest or newest
// first, read through the chain reader so each carries its hashes.
const pageEvents = async (
  tx: Tx,
  org: OrgId,
  q: Filters & {
    after?: number | undefined;
    before?: number | undefined;
    order?: "asc" | "desc" | undefined;
    limit: number;
  },
) => {
  const search = q.search?.trim() && `%${escapeLike(q.search.trim())}%`;
  const filtered = await tx
    .select({ seq: auditEvents.seq })
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.organizationId, org),
        q.after === undefined ? undefined : gt(auditEvents.seq, q.after),
        q.before === undefined ? undefined : lt(auditEvents.seq, q.before),
        q.action ? eq(auditEvents.action, q.action) : undefined,
        q.actor ? eq(auditEvents.actorId, q.actor) : undefined,
        q.caseId ? eq(auditEvents.caseId, q.caseId) : undefined,
        q.from ? gte(auditEvents.occurredAt, new Date(q.from)) : undefined,
        q.to ? lt(auditEvents.occurredAt, new Date(q.to)) : undefined,
        q.actorType ? actorTypeIs(q.actorType) : undefined,
        q.actionGroup
          ? or(
              ...ACTION_GROUPS[q.actionGroup].map((prefix) =>
                like(auditEvents.action, `${escapeLike(prefix)}%`),
              ),
            )
          : undefined,
        search
          ? or(
              ilike(auditEvents.action, search),
              ilike(auditEvents.targetType, search),
              ilike(auditEvents.targetId, search),
            )
          : undefined,
      ),
    )
    .orderBy(q.order === "desc" ? desc(auditEvents.seq) : asc(auditEvents.seq))
    .limit(q.limit);
  if (filtered.length === 0) return [];
  const page = await readAuditEvents(tx, org, {
    seqs: filtered.map((r) => r.seq),
  });
  return q.order === "desc" ? page.reverse() : page;
};

// The UTC day an event happened, to name the manifest that covers it.
const dayOfSeq = async (tx: Tx, org: OrgId, seq: number) => {
  const [row] = await readAuditEvents(tx, org, { seqs: [seq] });
  return row ? row.occurredAt.slice(0, 10) : null;
};

// The longest range one export may cover.
export const EXPORT_MAX_DAYS = 90;
const EXPORT_PAGE = 500;

const COLUMNS = [
  "id",
  "seq",
  "occurredAt",
  "actorType",
  "actorId",
  "onBehalfOf",
  "action",
  "targetType",
  "targetId",
  "caseId",
  "requestId",
  "ip",
  "data",
  "prevHash",
  "hash",
] as const;

const csvCell = (value: unknown) => {
  const text =
    value === null || value === undefined
      ? ""
      : typeof value === "string"
        ? value
        : JSON.stringify(value);
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
};

const FORMATS = {
  csv: {
    type: "text/csv; charset=utf-8",
    header: `${COLUMNS.join(",")}\r\n`,
    line: (e: ReturnType<typeof toEvent>) =>
      `${COLUMNS.map((c) => csvCell(e[c])).join(",")}\r\n`,
  },
  ndjson: {
    type: "application/x-ndjson",
    header: "",
    line: (e: ReturnType<typeof toEvent>) => `${JSON.stringify(e)}\n`,
  },
} as const;

const ExportRequest = z
  .object({
    format: z.enum(["csv", "ndjson"]).openapi({
      description: "csv (RFC 4180, a header row, data as JSON) or ndjson",
    }),
    from: z.string().datetime().openapi({ description: "Inclusive start" }),
    to: z.string().datetime().openapi({ description: "Exclusive end" }),
    action: z.string().optional(),
    actor: z.string().optional(),
    caseId: z.string().optional(),
  })
  .strict()
  .openapi("AuditExportRequest");

// Checked before the body, so a caller without the right or the plan learns
// that first.
const exportAllowed = createMiddleware<{
  Bindings: Env;
  Variables: OrgVariables;
}>(async (c, next) => {
  if (c.var.caller.role !== "owner")
    throw new HTTPException(403, {
      message: "Only Owners can export the audit log.",
    });
  (await getPlan(c.env, c.var.org)).assert("audit_export");
  await next();
});

const toEvent = (row: AuditRow) => ({
  ...row,
  data: row.data as Record<string, unknown>,
  prevHash: toHex(row.prevHash),
  hash: toHex(row.hash),
});

// Walk the whole chain, then check each signed daily manifest against it.
const verifyChain = async (
  env: Env,
  org: OrgId,
): Promise<VerificationResult> => {
  const { chain, heads, breakDay } = await withOrg(env, org, async (tx) => {
    const chain = await verifyAuditChain(tx, org);
    const breakDay = chain.firstBreak
      ? ((await dayOfSeq(tx, org, chain.firstBreak.seq)) ??
        (await dayOfSeq(tx, org, chain.checkedThroughSeq)))
      : null;
    const heads = new Map<number, string>();
    let after = 0;
    for (;;) {
      const page = await readAuditEvents(tx, org, { afterSeq: after });
      for (const row of page) heads.set(row.seq, toHex(row.hash));
      if (page.length < 1000) break;
      after = page.at(-1)!.seq;
    }
    return { chain, heads, breakDay };
  });
  if (!chain.ok)
    return {
      ok: false,
      checkedThroughSeq: chain.checkedThroughSeq,
      anchorsChecked: 0,
      ...(chain.firstBreak
        ? { firstBreak: { ...chain.firstBreak, day: breakDay } }
        : {}),
    };

  const days: string[] = [];
  let cursor: string | undefined;
  do {
    const listed = await env.AUDIT.list({
      prefix: `audit/${org}/`,
      ...(cursor ? { cursor } : {}),
    });
    for (const object of listed.objects)
      if (object.key.endsWith("/manifest.json"))
        days.push(object.key.split("/").slice(2, 5).join("-"));
    cursor = listed.truncated ? listed.cursor : undefined;
  } while (cursor);
  days.sort();

  let anchorsChecked = 0;
  let previous: string | null = null;
  for (const day of days) {
    const manifest = await (
      await env.AUDIT.get(manifestKey(org, day))
    )?.json<AuditManifest>();
    const expected =
      manifest && manifest.lastSeq === 0
        ? "0".repeat(64)
        : manifest && heads.get(manifest.lastSeq);
    const contiguous =
      previous === null ||
      new Date(`${day}T00:00:00Z`).getTime() -
        new Date(`${previous}T00:00:00Z`).getTime() ===
        86_400_000;
    if (!manifest || !contiguous)
      return {
        ok: false,
        checkedThroughSeq: chain.checkedThroughSeq,
        anchorsChecked,
        firstBreak: {
          seq: manifest?.firstSeq ?? 0,
          reason: "anchor_missing" as const,
          day:
            manifest || previous === null
              ? day
              : new Date(
                  new Date(`${previous}T00:00:00Z`).getTime() + 86_400_000,
                )
                  .toISOString()
                  .slice(0, 10),
        },
      };
    if (
      !(await checkSignature(env, manifest)) ||
      expected !== manifest.headHash
    )
      return {
        ok: false,
        checkedThroughSeq: chain.checkedThroughSeq,
        anchorsChecked,
        firstBreak: {
          seq: manifest.lastSeq,
          reason: "anchor_mismatch" as const,
          day,
        },
      };
    anchorsChecked++;
    previous = day;
  }
  return {
    ok: true,
    checkedThroughSeq: chain.checkedThroughSeq,
    anchorsChecked,
  };
};

export const auditRoutes = new OpenAPIHono<{
  Bindings: Env;
  Variables: OrgVariables;
}>()
  .openapi(
    createRoute({
      method: "get",
      path: "/audit-events",
      tags: ["Audit"],
      request: {
        params: OrgParam,
        query: z.object({
          after: z.coerce.number().int().min(0).optional(),
          before: z.coerce.number().int().min(1).optional().openapi({
            description: "Only events with a lower seq",
          }),
          order: z.enum(["asc", "desc"]).default("asc").openapi({
            description:
              "asc (oldest first; pass next as after) or desc (newest first; pass next as before)",
          }),
          limit: z.coerce.number().int().min(1).max(500).default(100),
          action: z.string().optional(),
          actionGroup: z
            .enum(Object.keys(ACTION_GROUPS) as [ActionGroup, ...ActionGroup[]])
            .optional()
            .openapi({ description: "Only actions in this group" }),
          actor: z.string().optional(),
          actorType: z.enum(ACTOR_TYPES).optional().openapi({
            description:
              "Only this kind of actor; directory_sync is SCIM, platform the rest of the platform",
          }),
          caseId: z.string().optional(),
          from: z.string().datetime().optional(),
          to: z.string().datetime().optional(),
          search: z.string().max(200).optional().openapi({
            description:
              "Case-insensitive text in the action, target type or target id",
          }),
        }),
      },
      responses: {
        200: {
          content: {
            "application/json": {
              schema: z.object({
                events: z.array(AuditEvent),
                next: z.number().nullable(),
              }),
            },
          },
          description:
            "Events in the requested order; pass next as after (asc) or before (desc)",
        },
      },
    }),
    async (c) => {
      requireAdmin(c.var.caller);
      const q = c.req.valid("query");
      const org = c.var.org;
      const rows = await withOrg(c.env, org, (tx) => pageEvents(tx, org, q));
      return c.json(
        {
          events: rows.map(toEvent),
          next: rows.length === q.limit ? rows.at(-1)!.seq : null,
        },
        200,
      );
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/audit-events/verify",
      tags: ["Audit"],
      request: { params: OrgParam },
      responses: {
        200: {
          content: { "application/json": { schema: Verification } },
          description: "Whether the chain and its signed daily copies agree",
        },
      },
    }),
    async (c) => {
      requireAdmin(c.var.caller);
      const org = c.var.org;
      const result = await verifyChain(c.env, org);
      const stored = {
        verifiedAt: new Date(),
        ok: result.ok,
        checkedThroughSeq: result.checkedThroughSeq,
        anchorsChecked: result.anchorsChecked,
        breakSeq: result.firstBreak?.seq ?? null,
        breakReason: result.firstBreak?.reason ?? null,
        breakDay: result.firstBreak?.day ?? null,
      };
      await withOrg(c.env, org, (tx) =>
        tx
          .insert(auditVerifications)
          .values({ organizationId: org, ...stored })
          .onConflictDoUpdate({
            target: auditVerifications.organizationId,
            set: stored,
          }),
      );
      return c.json(
        {
          ok: result.ok,
          checkedThroughSeq: result.checkedThroughSeq,
          anchorsChecked: result.anchorsChecked,
          ...(result.firstBreak
            ? {
                firstBreak: {
                  seq: result.firstBreak.seq,
                  reason: result.firstBreak.reason,
                },
              }
            : {}),
        },
        200,
      );
    },
  )
  .openapi(
    createRoute({
      method: "get",
      path: "/audit-events/verification",
      tags: ["Audit"],
      request: { params: OrgParam },
      responses: {
        200: {
          content: {
            "application/json": { schema: Verification.nullable() },
          },
          description: "The last verification, or null before the first",
        },
      },
    }),
    async (c) => {
      requireAdmin(c.var.caller);
      const org = c.var.org;
      const [row] = await withOrg(c.env, org, (tx) =>
        tx.select().from(auditVerifications),
      );
      if (!row) return c.json(null, 200);
      return c.json(
        {
          ok: row.ok,
          checkedThroughSeq: row.checkedThroughSeq,
          anchorsChecked: row.anchorsChecked,
          ...(row.breakSeq !== null && row.breakReason
            ? {
                firstBreak: {
                  seq: row.breakSeq,
                  reason: row.breakReason as BreakReason,
                  day: row.breakDay,
                },
              }
            : {}),
          verifiedAt: row.verifiedAt.toISOString(),
        },
        200,
      );
    },
  )
  .openapi(
    createRoute({
      method: "get",
      path: "/audit-events/{id}",
      tags: ["Audit"],
      request: { params: OrgParam.extend({ id: z.string() }) },
      responses: {
        200: {
          content: { "application/json": { schema: AuditEvent } },
          description: "One event",
        },
      },
    }),
    async (c) => {
      requireAdmin(c.var.caller);
      const org = c.var.org;
      const id = c.req.valid("param").id;
      const row = await withOrg(c.env, org, async (tx) => {
        const [found] = await tx
          .select({ seq: auditEvents.seq })
          .from(auditEvents)
          .where(eq(auditEvents.id, id));
        if (!found) return null;
        const [event] = await readAuditEvents(tx, org, {
          afterSeq: found.seq - 1,
          limit: 1,
        });
        return event ?? null;
      });
      if (!row) throw new HTTPException(404, { message: "No such event." });
      return c.json(toEvent(row), 200);
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/audit-events/export",
      tags: ["Audit"],
      summary: `Export events in a date range of up to ${EXPORT_MAX_DAYS} days as CSV or NDJSON (Owners only, paid plans)`,
      description:
        "The file streams in ascending seq order with each event's hashes, so it can be checked against the chain. The export itself is recorded as audit.exported.",
      middleware: [exportAllowed] as const,
      request: {
        params: OrgParam,
        body: {
          content: { "application/json": { schema: ExportRequest } },
          required: true,
        },
      },
      responses: {
        200: {
          content: {
            "text/csv": { schema: z.string() },
            "application/x-ndjson": { schema: z.string() },
          },
          description: "The events, streamed as an attachment",
        },
        400: {
          description: `An invalid body, or a range that is empty or longer than ${EXPORT_MAX_DAYS} days`,
        },
        403: {
          description:
            "Not an Owner, or the plan does not include audit export",
        },
      },
    }),
    async (c) => {
      const input = c.req.valid("json");
      const org = c.var.org;
      const from = new Date(input.from);
      const to = new Date(input.to);
      if (to <= from)
        throw new ApiError(400, "invalid_range", "to must be after from.");
      if (to.getTime() - from.getTime() > EXPORT_MAX_DAYS * 86_400_000)
        throw new ApiError(
          400,
          "range_too_long",
          `Export at most ${EXPORT_MAX_DAYS} days at a time.`,
        );
      await withOrg(c.env, org, (tx) =>
        audit(tx, {
          ...eventBase(c.var),
          action: "audit.exported",
          targetType: "organization",
          targetId: org,
          data: {
            format: input.format,
            from: input.from,
            to: input.to,
            filters: {
              action: input.action ?? null,
              actor: input.actor ?? null,
              caseId: input.caseId ?? null,
            },
          },
        }),
      );
      await trackEvent(
        c.env,
        "audit_exported",
        org,
        c.var.caller.type === "person" ? c.var.caller.userId : null,
        {
          format: input.format,
          days: Math.ceil((to.getTime() - from.getTime()) / 86_400_000),
        },
      );
      const format = FORMATS[input.format];
      const encoder = new TextEncoder();
      // Pages are written as the client reads them: each write waits until
      // the previous chunk was taken, so at most a page is held in memory.
      const { readable, writable } = new TransformStream<
        Uint8Array,
        Uint8Array
      >();
      const writer = writable.getWriter();
      void (async () => {
        try {
          if (format.header) await writer.write(encoder.encode(format.header));
          let after: number | undefined;
          for (;;) {
            const page = await withOrg(c.env, org, (tx) =>
              pageEvents(tx, org, { ...input, after, limit: EXPORT_PAGE }),
            );
            if (page.length)
              await writer.write(
                encoder.encode(
                  page.map((r) => format.line(toEvent(r))).join(""),
                ),
              );
            if (page.length < EXPORT_PAGE) break;
            after = page.at(-1)!.seq;
          }
          await writer.close();
        } catch (error) {
          await writer.abort(error);
        }
      })();
      const name = `audit-events-${input.from.slice(0, 10)}-${input.to.slice(0, 10)}.${input.format}`;
      return new Response(readable, {
        status: 200,
        headers: {
          "content-type": format.type,
          "content-disposition": `attachment; filename="${name}"`,
          "cache-control": "no-store",
        },
      });
    },
  );
