// The inbox (design doc 06), as apps/api/src/inbox.ts works it out, and read
// marks, kept per item key. Live sync sends the same items as rows.

import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { withOrg } from "@preprocess/db/client";
import { inboxReads } from "@preprocess/db/schema/cases";
import { HTTPException } from "hono/http-exception";

import type { Caller, OrgVariables } from "../caller.ts";
import type { Env } from "../env.ts";
import { inboxItems } from "../inbox.ts";
import { Change } from "./guardrails.ts";

const OrgParam = z.object({ org: z.string() });

const json = <T extends z.ZodType>(schema: T, description: string) => ({
  content: { "application/json": { schema } },
  description,
});

const InboxItem = z
  .object({
    key: z.string().openapi({
      description:
        '"waiting:<caseId>:<since>", "mention:<id>", "assigned:<caseId>:<at>", "approval:<approvalId>", "guardrail:<requestId>", "memory:<memoryId>" or "review:<caseId>:<since>"',
    }),
    kind: z.enum([
      "waiting",
      "mention",
      "assigned",
      "approval",
      "guardrail",
      "memory",
      "review",
    ]),
    at: z.string().datetime(),
    read: z.boolean(),
    case: z
      .object({
        id: z.string(),
        agent: z.object({ id: z.string(), slug: z.string() }),
        title: z.string().nullable(),
        status: z.string(),
      })
      .nullable()
      .openapi({ description: "Null for guardrail requests" }),
    group: z
      .object({ id: z.string(), slug: z.string(), name: z.string() })
      .nullable()
      .openapi({
        description:
          "The group waited on or mentioned, or the group named to approve (null: any operator)",
      }),
    message: z.string().nullable().openapi({
      description: "A mention's message, or a proposed memory rule's text",
    }),
    approval: z
      .object({
        id: z.string(),
        level: z.enum(["tool", "field", "completion"]),
        target: z.string().openapi({
          description: "The tool name or field path; empty for completion",
        }),
        payload: z.unknown(),
        reason: z.string().nullable(),
      })
      .nullable()
      .openapi({ description: 'What to approve; set when kind is "approval"' }),
    guardrail: z
      .object({
        id: z.string(),
        agent: z
          .object({ id: z.string(), slug: z.string() })
          .nullable()
          .openapi({ description: "Null when the request covers every agent" }),
        change: Change,
        reason: z.string().nullable(),
        requestedBy: z.object({ type: z.string(), id: z.string() }),
      })
      .nullable()
      .openapi({
        description: 'The loosening asked for; set when kind is "guardrail"',
      }),
    review: z
      .object({
        fields: z.array(z.string()).openapi({
          description: "Paths of visible fields waiting for a person's review",
        }),
      })
      .nullable()
      .openapi({ description: 'Set when kind is "review"' }),
  })
  .openapi("InboxItem");

const person = (caller: Caller) => {
  if (caller.type !== "person")
    throw new HTTPException(403, {
      message: "The inbox belongs to a person, not an API key.",
    });
  return caller;
};

export const inboxRoutes = new OpenAPIHono<{
  Bindings: Env;
  Variables: OrgVariables;
}>()
  .openapi(
    createRoute({
      method: "get",
      path: "/inbox",
      tags: ["Inbox"],
      summary: "The signed-in person's inbox, newest first",
      request: { params: OrgParam },
      responses: {
        200: json(
          z.object({ items: z.array(InboxItem), unread: z.number() }),
          "Inbox items",
        ),
      },
    }),
    async (c) => {
      const caller = person(c.var.caller);
      const items = await withOrg(c.env, c.var.org, (tx) =>
        inboxItems(tx, caller),
      );
      return c.json(
        { items, unread: items.filter((i) => !i.read).length },
        200,
      );
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/inbox/read",
      tags: ["Inbox"],
      summary: "Mark inbox items read",
      request: {
        params: OrgParam,
        body: {
          content: {
            "application/json": {
              schema: z.object({
                keys: z.array(z.string().min(1).max(200)).min(1).max(500),
              }),
            },
          },
          required: true,
        },
      },
      responses: { 204: { description: "Marked" } },
    }),
    async (c) => {
      const { userId } = person(c.var.caller);
      const { keys } = c.req.valid("json");
      await withOrg(c.env, c.var.org, (tx) =>
        tx
          .insert(inboxReads)
          .values(
            keys.map((itemKey) => ({
              organizationId: c.var.org,
              userId,
              itemKey,
            })),
          )
          .onConflictDoNothing(),
      );
      return c.body(null, 204);
    },
  );
