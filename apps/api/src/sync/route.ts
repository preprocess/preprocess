// GET /v1/orgs/{org}/sync: a tab's live sync WebSocket (design doc 11).
// People only, by their session; the organization's sync object gets the
// person and session from here, never from the client.

import { HTTPException } from "hono/http-exception";
import { OpenAPIHono } from "@hono/zod-openapi";

import type { OrgVariables } from "../caller.ts";
import type { Env } from "../env.ts";
import { reportSync } from "./health.ts";
import { orgSync } from "./org-sync.ts";

export const syncRoutes = new OpenAPIHono<{
  Bindings: Env;
  Variables: OrgVariables;
}>()
  .get("/sync", async (c) => {
    if (c.req.header("upgrade")?.toLowerCase() !== "websocket")
      throw new HTTPException(426, {
        message: "Expected a WebSocket upgrade.",
      });
    const { caller, org, session } = c.var;
    if (caller.type !== "person" || !session)
      throw new HTTPException(403, { message: "Live sync is for people." });
    try {
      const response = await orgSync(c.env, org).fetch("https://sync/connect", {
        headers: {
          upgrade: "websocket",
          "x-sync-org": org,
          "x-sync-user": caller.userId,
          "x-sync-session": session.id,
          "x-sync-expires": String(session.expiresAt.getTime()),
        },
      });
      if (response.status !== 101) reportSync(c.env, "connect_failed");
      return response;
    } catch (error) {
      reportSync(c.env, "connect_failed");
      throw error;
    }
  })
  // The frames a new socket's hello would get, for the app to render the
  // first page with (design doc 11, Seeding). `entities` are what the tab
  // keeps (default: case) and `need` what this page shows (default: case),
  // comma-separated. Null when what the page needs is too large to carry in
  // a page; the socket sends it then.
  .get("/sync/seed", async (c) => {
    const { caller, org } = c.var;
    if (caller.type !== "person")
      throw new HTTPException(403, { message: "Live sync is for people." });
    const list = (name: string) => c.req.query(name)?.split(",");
    const frames = await orgSync(c.env, org).seed(
      org,
      caller.userId,
      list("entities"),
      list("need"),
    );
    return c.json({ frames }, 200, { "cache-control": "no-store" });
  });
