// What the app needs to render a document, in one round trip (PRE-197): the
// session, the person's organizations and, for an Owner who must start a plan
// first, the checkout to send them to. Each part is the answer of the route the
// app read it from before, served here by the same handlers in this isolate, so
// who sees what is decided exactly as it was. Those routes stay as they are.

import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";

import type { Env } from "../env.ts";

type Dispatch = (
  request: Request,
  env: Env,
  ctx: Context["executionCtx"],
) => Response | Promise<Response>;

type SessionBody = {
  session: { activeOrganizationId?: string | null };
  user: { firstName?: string | null; lastName?: string | null };
} | null;

const BASE = "https://app.invalid";

// A same-origin path, or "/", as the app's safeRedirect reads it.
const safePath = (value: string) => {
  if (!value.startsWith("/")) return "/";
  const url = new URL(value, BASE);
  return url.origin === BASE ? `${url.pathname}${url.search}${url.hash}` : "/";
};

const Organization = z
  .object({ id: z.string(), name: z.string() })
  .openapi("DocumentOrganization");

const MeDocument = z
  .object({
    session: z.object({}).passthrough().nullable().openapi({
      description:
        "What GET /api/auth/get-session answers: the session and its user, or null when signed out",
    }),
    organizations: z.array(Organization).openapi({
      description: "The person's organizations, by name",
    }),
    checkout: z.string().nullable().openapi({
      description:
        "The checkout an Owner must start a plan at before working, returning to redirect; null otherwise",
    }),
  })
  .openapi("MeDocument");

export const meDocumentRoutes = (dispatch: Dispatch) =>
  new OpenAPIHono<{ Bindings: Env }>().openapi(
    createRoute({
      method: "get",
      path: "/document",
      tags: ["Me"],
      summary:
        "The session, organizations and required checkout the app reads for each document",
      request: {
        query: z.object({
          redirect: z.string().optional().openapi({
            description:
              "The page being opened; without it, checkout is not looked up",
          }),
        }),
      },
      responses: {
        200: {
          content: { "application/json": { schema: MeDocument } },
          description: "The document's data",
        },
      },
    }),
    async (c) => {
      const { redirect } = c.req.valid("query");
      const read = (path: string, init: RequestInit = {}) => {
        const headers = new Headers(c.req.raw.headers);
        headers.delete("content-length");
        if (typeof init.body === "string")
          headers.set("content-type", "application/json");
        return dispatch(
          new Request(new URL(path, c.req.url), { ...init, headers }),
          c.env,
          c.executionCtx,
        );
      };
      const json = async <T>(path: string) => {
        const response = await read(path);
        if (!response.ok) {
          await response.body?.cancel();
          throw new HTTPException(502, {
            message: `GET ${path}: ${response.status}`,
          });
        }
        return response.json<T>();
      };

      const session = await json<SessionBody>("/api/auth/get-session");
      if (!session)
        return c.json(
          { session: null, organizations: [], checkout: null },
          200,
        );

      // Checkout comes after the name, as the app's own gates do.
      const org = session.session.activeOrganizationId;
      const named =
        !!session.user.firstName?.trim() && !!session.user.lastName?.trim();
      const requiredCheckout = async () => {
        if (!org || redirect === undefined || !named) return null;
        const base = `/v1/orgs/${encodeURIComponent(org)}/billing`;
        const gate = await read(`${base}/required`);
        if (!gate.ok) {
          await gate.body?.cancel();
          return null;
        }
        if (!(await gate.json<{ required: boolean }>()).required) return null;
        const checkout = await read(`${base}/checkout`, {
          method: "POST",
          body: JSON.stringify({
            plan: "free",
            returnTo: `${new URL(c.req.url).origin}${safePath(redirect)}`,
          }),
        });
        if (!checkout.ok) {
          await checkout.body?.cancel();
          return null;
        }
        return (await checkout.json<{ url: string }>()).url;
      };

      const [organizations, checkout] = await Promise.all([
        json<{ id: string; name: string }[]>("/api/auth/organization/list"),
        requiredCheckout(),
      ]);
      return c.json(
        {
          session,
          organizations: organizations
            .map(({ id, name }) => ({ id, name }))
            .sort((left, right) => left.name.localeCompare(right.name)),
          checkout,
        },
        200,
      );
    },
  );
