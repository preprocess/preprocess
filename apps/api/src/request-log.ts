import { initLogs, isolateRequest, routeOf, trafficOf } from "@preprocess/logs";
import { evlog, type EvlogVariables } from "evlog/hono";
import type { Context, Hono } from "hono";
import { cors } from "hono/cors";
import { routePath } from "hono/route";

import type { Env } from "./env.ts";
import { sendLogs } from "./log-send.ts";

// The route a request matched, as a template, else its path with ids taken
// out (routeOf).
export const routeTemplate = (c: Context) => {
  const route = routePath(c, -1);
  return route && route !== "*" && !route.endsWith("/*")
    ? route
    : routeOf(c.req.path);
};

// One wide event per request (design doc 09). The run log keeps the ones an
// organization's caller made; PostHog, where configured, gets every request's
// route, status and duration, and its errors.
export const useRequestLog = (
  app: Hono<{ Bindings: Env } & EvlogVariables>,
) => {
  app.use(async (c, next) => {
    initLogs("api", (records) => sendLogs(c.env, records), c.env);
    await next();
  });
  app.use(evlog());
  app.use(async (c, next) => {
    const request = isolateRequest();
    await next();
    c.get("log").set({
      route: routeTemplate(c),
      traffic: trafficOf(c.req.path, c.req.header("user-agent") ?? null),
      isolateRequest: request,
    });
  });
  app.use("*", cors());
};
