import type { EvlogVariables } from "evlog/hono";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";

import { handleAuthRequest } from "./auth.ts";
import type { Env } from "./env.ts";
import { authRateLimit } from "./rate-limit.ts";
import { useRequestLog } from "./request-log.ts";

// Better Auth, without the product API. A fresh isolate's first request is
// a session read, and loading the caller, OpenAPI and route modules there
// is CPU that request never uses. The same handler answers /api/auth/*.
export const app = new Hono<{ Bindings: Env } & EvlogVariables>();

useRequestLog(app);

app.onError((error, c) => {
  if (error instanceof HTTPException)
    return error.res
      ? error.getResponse()
      : c.json({ error: error.message || "error" }, error.status);
  console.error(error);
  return c.text("Internal Server Error", 500);
});

app.on(
  ["GET", "POST"],
  "/api/auth/*",
  async (c) =>
    (await authRateLimit(c.env, c.req.raw, (p) =>
      c.executionCtx.waitUntil(p),
    )) ?? handleAuthRequest(c.env, c.req.raw),
);

app.on(["PUT", "PATCH", "DELETE"], "/api/auth/scim/v2/*", (c) =>
  handleAuthRequest(c.env, c.req.raw),
);
