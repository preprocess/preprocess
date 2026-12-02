// GET /v1/orgs/{org}/sync: a tab's live sync WebSocket (design doc 11).
// People only, by their session; the organization's sync object gets the
// person and session from here, never from the client.

import { HTTPException } from "hono/http-exception";
import { OpenAPIHono } from "@hono/zod-openapi";
import { withOrg } from "@preprocess/db/client";

import type { OrgVariables } from "../caller.ts";
import type { Env } from "../env.ts";
import { reportSync } from "./health.ts";
import { orgSync } from "./org-sync.ts";
import { PAGE_EXTRAS, pageExtras } from "./page-extras.ts";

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
  // comma-separated; an empty `need` asks for no frames, for a tab that
  // holds its rows. Frames are null when what the page needs is too large
  // to carry in a page, or the sync object can't answer; the socket sends it
  // then. `with` adds the page's other reads and `agent` an agent's header
  // (page-extras.ts), read beside the sync object's.
  .get("/sync/seed", async (c) => {
    const { caller, org } = c.var;
    if (caller.type !== "person")
      throw new HTTPException(403, { message: "Live sync is for people." });
    const list = (name: string) => c.req.query(name)?.split(",");
    const wanted = PAGE_EXTRAS.filter((extra) => list("with")?.includes(extra));
    const agent = c.req.query("agent");
    // A listed test org's pages ask for seeds that run together, and give up
    // after the deadline so a cold object never holds the document open.
    const parallel = c.req.header("x-seed-parallel") === "on";
    const seed = () =>
      orgSync(c.env, org)
        .seed(org, caller.userId, list("entities"), list("need"), parallel)
        .catch((error: unknown) => {
          console.error("sync: seed", org, error);
          return null;
        });
    // The deadline only races the parallel path. A race against a bare null
    // would resolve at once and hand every page empty frames.
    const bounded = parallel
      ? Promise.race([
          seed(),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 400)),
        ])
      : seed();
    const [frames, extras] = await Promise.all([
      c.req.query("need") === "" ? null : bounded,
      wanted.length > 0 || agent !== undefined
        ? withOrg(c.env, org, (tx) => pageExtras(tx, caller, wanted, agent))
        : null,
    ]);
    return c.json({ frames, ...extras }, 200, { "cache-control": "no-store" });
  });
