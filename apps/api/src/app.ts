import { initLogs, routeOf, trafficOf } from "@preprocess/logs";
import type { ProductProperties } from "@preprocess/logs";
import { ModelError } from "@preprocess/models/client";
import { evlog, type EvlogVariables } from "evlog/hono";
import { OpenAPIHono } from "@hono/zod-openapi";
import { runMode } from "@preprocess/runmode";
import {
  CHANGED_HEADER,
  WRITE_ORIGIN_HEADER,
  writeOrigin,
} from "@preprocess/sync/protocol";
import { Hono, type Context } from "hono";
import { cors } from "hono/cors";
import { HTTPException } from "hono/http-exception";
import { routePath } from "hono/route";

import { trackEvent } from "./analytics.ts";
import { publicKeys } from "./audit-anchor.ts";
import { handleAuthRequest } from "./auth.ts";
import { invitationPreview } from "./invitation-preview.ts";
import { orgCaller } from "./caller.ts";
import { authRateLimit, orgRateLimit } from "./rate-limit.ts";
import type { OrgVariables } from "./caller.ts";
import type { Env } from "./env.ts";
import { sendLogs } from "./logs.ts";
import { agentRoutes } from "./routes/agents.ts";
import { caseRoutes } from "./routes/cases.ts";
import { webhookRoutes } from "./routes/webhooks.ts";
import { inboxRoutes } from "./routes/inbox.ts";
import { auditRoutes } from "./routes/audit.ts";
import { groupRoutes } from "./routes/groups.ts";
import { scimRoutes } from "./routes/scim.ts";
import { organizationRoutes } from "./routes/organization.ts";
import { ssoRoutes } from "./routes/sso.ts";
import { githubCallbacks, githubRoutes } from "./routes/github.ts";
import { mcpCallback, mcpRoutes } from "./routes/mcp.ts";
import { secretRoutes } from "./routes/secrets.ts";
import { guardrailRoutes } from "./routes/guardrails.ts";
import { sandboxRoutes } from "./routes/sandboxes.ts";
import { scheduleRoutes } from "./routes/schedules.ts";
import { settingsRoutes } from "./routes/settings.ts";
import { spendingRoutes } from "./routes/spending.ts";
import { retentionRoutes } from "./routes/retention.ts";
import { licenseRoutes } from "./routes/license.ts";
import { billingRoutes } from "./routes/billing.ts";
import { autumnWebhook } from "./routes/autumn.ts";
import { logRoutes } from "./routes/logs.ts";
import { runRoutes } from "./routes/runs.ts";
import { otelRoutes } from "./routes/otel.ts";
import { evalRoutes } from "./routes/evals.ts";
import { memoryRoutes } from "./routes/memories.ts";
import { trainingRoutes, trainingTag } from "./routes/training.ts";
import { modelRoutes } from "./routes/models.ts";
import { captureRoutes } from "./routes/capture.ts";
import { datasetRoutes } from "./routes/datasets.ts";
import { feedbackRoutes } from "./routes/feedback.ts";
import { homeRoutes } from "./routes/home.ts";
import { meDocumentRoutes } from "./routes/me-document.ts";
import { meRoutes } from "./routes/me.ts";
import { buildTools, handleMcp, type Tool } from "./mcp-server.ts";
import { syncHealth } from "./sync/health.ts";
import { writeNotices } from "./sync/notices.ts";
import { pokeSync } from "./sync/publish.ts";
import { syncRoutes } from "./sync/route.ts";

const OPENAPI = {
  openapi: "3.1.0",
  info: { title: "Preprocess API", version: "1" },
};

export const app = new Hono<{ Bindings: Env } & EvlogVariables>();

// The route a request matched, as a template, else its path with ids taken
// out (routeOf).
const routeTemplate = (c: Context) => {
  const route = routePath(c, -1);
  return route && route !== "*" && !route.endsWith("/*")
    ? route
    : routeOf(c.req.path);
};

// One wide event per request (design doc 09). The run log keeps the ones an
// organization's caller made; PostHog, where configured, gets every request's
// route, status and duration, and its errors.
app.use(async (c, next) => {
  initLogs("api", (records) => sendLogs(c.env, records), c.env);
  await next();
});
app.use(evlog());
app.use(async (c, next) => {
  await next();
  c.get("log").set({
    route: routeTemplate(c),
    traffic: trafficOf(c.req.path, c.req.header("user-agent") ?? null),
  });
});
app.use("*", cors());

app.onError((error, c) => {
  if (error instanceof HTTPException)
    return error.res
      ? error.getResponse()
      : c.json({ error: error.message || "error" }, error.status);
  if (error instanceof ModelError)
    return c.json(
      { error: error.code, message: error.message },
      error.status as 400 | 429 | 502 | 503 | 504,
    );
  console.error(error);
  return c.text("Internal Server Error", 500);
});

app.get("/", (c) =>
  c.json({
    service: "api",
    stage: c.env.STAGE,
    runMode: runMode(c.env),
    modelService: c.env.MODEL_SERVICE_URL ? "configured" : "none",
  }),
);

// Better Auth: sign-up, sign-in, sessions, organizations, members,
// invitations and API keys. The app serves these on its own origin.
app.on(
  ["GET", "POST"],
  "/api/auth/*",
  async (c) =>
    (await authRateLimit(c.env, c.req.raw, (p) =>
      c.executionCtx.waitUntil(p),
    )) ?? handleAuthRequest(c.env, c.req.raw),
);
// Directory sync (scim.ts): SCIM also replaces, patches and deletes.
app.on(["PUT", "PATCH", "DELETE"], "/api/auth/scim/v2/*", (c) =>
  handleAuthRequest(c.env, c.req.raw),
);

// A signed-out invitee's view of their invitation, for the app's invitation
// page. Not part of /v1.
app.get("/api/invitations/:id", async (c) => {
  const preview = await invitationPreview(c.env, c.req.param("id"));
  return preview ? c.json(preview) : c.json({ error: "not_found" }, 404);
});

// The public half of the audit signing key, for checking manifests.
app.get("/v1/audit/keys", async (c) => c.json(await publicKeys(c.env)));

const orgApi = new OpenAPIHono<{
  Bindings: Env;
  Variables: OrgVariables & EvlogVariables["Variables"];
}>();
// The request's wide event joins the organization's run log only once the
// caller is known to belong to it.
orgApi.use(orgCaller);
// Its failed requests are api_error product events (analytics.ts) too, on
// the organization's group, so reliability reads per customer: every server
// error, and one client error in ten carrying weight 10. A rate limit's 429
// is rate_limited instead.
const CLIENT_ERROR_WEIGHT = 10;
orgApi.use(async (c, next) => {
  c.get("log").set({ organizationId: c.var.org });
  const started = Date.now();
  await next();
  c.get("log").set({
    timing: { ...c.var.callerMs, handler: Date.now() - started },
  });
  const { status } = c.res;
  if (status < 400 || status === 429) return;
  const server = status >= 500;
  if (!server && Math.random() * CLIENT_ERROR_WEIGHT >= 1) return;
  const { caller } = c.var;
  c.executionCtx.waitUntil(
    trackEvent(
      c.env,
      "api_error",
      c.var.org,
      caller.type === "person" ? caller.userId : null,
      {
        route: routeTemplate(c).toLowerCase(),
        method:
          c.req.method.toLowerCase() as ProductProperties<"api_error">["method"],
        status,
        status_class: server ? "server_error" : "client_error",
        caller: caller.type,
        weight: server ? 1 : CLIENT_ERROR_WEIGHT,
      },
    ),
  );
});
orgApi.use(orgRateLimit);
// Any write may have changed synced rows or who may see them: the
// organization's sync object pulls once the request is done, and sends the
// change notices a successful write announces (design doc 11). A write from
// a browser tab, which names its origin, waits for those kinds and returns
// them, so the tab refreshes them at once; its notice names the origin to
// that person's tabs, and the writing tab skips it. Other writes don't wait.
orgApi.use(async (c, next) => {
  await next();
  if (c.req.method === "GET" || c.req.method === "HEAD") return;
  const { env, executionCtx } = c;
  const { org, caller } = c.var;
  const tab = writeOrigin(c.req.header(WRITE_ORIGIN_HEADER));
  const notices = c.res.ok
    ? writeNotices(
        env,
        org,
        routePath(c, -1),
        (name) => c.req.param(name),
        () => c.req.json().catch(() => null),
        c.var.deletedFrom,
      ).catch((error: unknown) => {
        console.error(
          JSON.stringify({
            event: "sync.notices_failed",
            error: String(error),
          }),
        );
        return [];
      })
    : Promise.resolve([]);
  if (tab) {
    const kinds = await notices;
    if (kinds.length) c.header(CHANGED_HEADER, kinds.join(" "));
  }
  executionCtx.waitUntil(
    notices.then((kinds) =>
      pokeSync(
        env,
        org,
        kinds,
        tab && caller.type === "person"
          ? { tab, userId: caller.userId }
          : undefined,
      ),
    ),
  );
});
orgApi.route("/", syncRoutes);
orgApi.route("/", organizationRoutes);
orgApi.route("/", ssoRoutes);
orgApi.route("/", groupRoutes);
orgApi.route("/", auditRoutes);
orgApi.route("/", scimRoutes);
orgApi.route("/", agentRoutes);
orgApi.route("/", secretRoutes);
orgApi.route("/", mcpRoutes);
orgApi.route("/", caseRoutes);
orgApi.route("/", githubRoutes);
orgApi.route("/", spendingRoutes);
orgApi.route("/", billingRoutes);
orgApi.route("/", guardrailRoutes);
orgApi.route("/", sandboxRoutes);
orgApi.route("/", settingsRoutes);
orgApi.route("/", retentionRoutes);
orgApi.route("/", licenseRoutes);
orgApi.route("/", scheduleRoutes);
orgApi.route("/", webhookRoutes);
orgApi.route("/", inboxRoutes);
orgApi.route("/", logRoutes);
orgApi.route("/", runRoutes);
orgApi.route("/", otelRoutes);
orgApi.route("/", evalRoutes);
orgApi.route("/", memoryRoutes);
orgApi.route("/", trainingRoutes);
orgApi.route("/", modelRoutes);
orgApi.route("/", captureRoutes);
orgApi.route("/", datasetRoutes);
orgApi.route("/", feedbackRoutes);
orgApi.route("/", homeRoutes);

// The MCP server (src/mcp-server.ts) takes an organization API key, and each
// tool call is a request to this API with the same key, so the API's own
// permission checks decide what a tool may do.
let mcpTools: Tool[] | undefined;
orgApi.post("/mcp", async (c) => {
  if (c.var.caller.type !== "api_key")
    throw new HTTPException(401, {
      message: "The MCP server takes an organization API key.",
    });
  const message = (await c.req.json().catch(() => null)) as Parameters<
    typeof handleMcp
  >[0];
  const answer = await handleMcp(
    message,
    () =>
      (mcpTools ??= buildTools(
        v1.getOpenAPI31Document(OPENAPI) as unknown as Parameters<
          typeof buildTools
        >[0],
      )),
    (request) =>
      app.fetch(
        new Request(
          new URL(`/v1/orgs/${c.var.org}${request.path}`, c.req.url),
          {
            method: request.method,
            headers: {
              "content-type": "application/json",
              authorization: c.req.header("authorization") ?? "",
              "x-api-key": c.req.header("x-api-key") ?? "",
              "x-preprocess-client": "mcp",
            },
            body: request.body ?? null,
          },
        ),
        c.env,
        c.executionCtx,
      ),
  );
  return answer ? c.json(answer) : c.body(null, 202);
});
orgApi.get("/mcp", (c) => c.body(null, 405, { allow: "POST" }));

const v1 = new OpenAPIHono<{ Bindings: Env }>();
// The live sync pipe's health, for the status page (sync/health.ts).
v1.get("/sync/health", async (c) => {
  const health = await syncHealth(c.env);
  return c.json(health, health.ok ? 200 : 503, { "cache-control": "no-store" });
});
v1.route("/orgs/:org", orgApi);
// Signed out too, so before meRoutes and its sign-in check.
v1.route(
  "/me",
  meDocumentRoutes((request, env, ctx) => app.fetch(request, env, ctx)),
);
v1.route("/me", meRoutes);
v1.route("/", mcpCallback);
v1.route("/", githubCallbacks);
v1.route("/", autumnWebhook);
v1.doc31("/openapi.json", (c) => ({ ...OPENAPI, tags: [trainingTag(c.env)] }));
app.route("/v1", v1);
