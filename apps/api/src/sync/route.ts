// GET /v1/orgs/{org}/sync: a tab's live sync WebSocket (design doc 11).
// People only, by their session; the organization's sync object gets the
// person and session from here, never from the client.

import { HTTPException } from "hono/http-exception";
import { OpenAPIHono } from "@hono/zod-openapi";

import { readSession } from "../auth.ts";
import type { OrgVariables } from "../caller.ts";
import type { Env } from "../env.ts";
import { reportSync } from "./health.ts";
import { orgSync } from "./org-sync.ts";

export const syncRoutes = new OpenAPIHono<{
  Bindings: Env;
  Variables: OrgVariables;
}>().get("/sync", async (c) => {
  if (c.req.header("upgrade")?.toLowerCase() !== "websocket")
    throw new HTTPException(426, { message: "Expected a WebSocket upgrade." });
  const { caller, org } = c.var;
  if (caller.type !== "person")
    throw new HTTPException(403, { message: "Live sync is for people." });
  const session = await readSession(c.env, c.req.raw);
  if (!session || session.user.id !== caller.userId)
    throw new HTTPException(401, { message: "Sign in first." });
  try {
    const response = await orgSync(c.env, org).fetch("https://sync/connect", {
      headers: {
        upgrade: "websocket",
        "x-sync-org": org,
        "x-sync-user": caller.userId,
        "x-sync-session": session.session.id,
        "x-sync-expires": String(new Date(session.session.expiresAt).getTime()),
      },
    });
    if (response.status !== 101) reportSync(c.env, "connect_failed");
    return response;
  } catch (error) {
    reportSync(c.env, "connect_failed");
    throw error;
  }
});
