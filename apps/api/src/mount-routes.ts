import type { Hono } from "hono";
import { RegExpRouter } from "hono/router/reg-exp-router";
import { SmartRouter } from "hono/router/smart-router";
import { TrieRouter } from "hono/router/trie-router";
import { mergePath } from "hono/utils/url";

import type { Env } from "./env.ts";

// Route modules stay out of the app's import graph. A fresh isolate's first
// request is almost always a session read or the sync health probe, and
// evaluating every route there costs about 300 ms of CPU (PRE-197). Each
// request mounts only the modules its path needs, in the same order as
// before. A path we didn't match mounts everything and is tried once more,
// so a missed prefix answers the same as before, one evaluation later.

type App = Hono<{ Bindings: Env }>;
// Route modules are OpenAPIHono apps with their own variables. Hono's route()
// type is invariant in those, so the mounter treats them as the sub-apps
// route() already accepted when they were imported statically.
type Routes = Parameters<App["route"]>[1];
type Tag = { name: string; description: string };

type Spec = {
  name: string;
  test: (pathname: string) => boolean;
  // Imports the module. Registration happens afterwards, in spec order, so
  // overlapping paths keep the order they had when every route was static.
  load: () => Promise<unknown>;
  mount: (routes: Routes) => void;
};

const routesOf = (routes: unknown) => routes as Routes;

const has = (pattern: RegExp) => (pathname: string) => pattern.test(pathname);

let trainingTag: (env: Env) => Tag = () => ({
  name: "Training",
  description: "",
});

export const trainingTagFor = (env: Env) => trainingTag(env);

// Hono copies a sub-app's routes into the parent when route() is called, then
// compiles that copy on the first request and ignores anything added later.
// Mounting onto orgApi after app.route("/v1", v1) therefore never reaches the
// app that serves the request. Each mount is copied onto the serving app, and
// its router is rebuilt from the whole list, so a route registered after the
// first request matches the same way as one registered at startup.
const rebuild = (serving: App) => {
  const router = new SmartRouter({
    routers: [new RegExpRouter(), new TrieRouter()],
  });
  for (const route of serving.routes)
    router.add(route.method, route.path, [route.handler, route]);
  serving.router = router as typeof serving.router;
};

export const createMounter = (v1: App, serving: App) => {
  let dirty = false;
  const publish = (before: number) => {
    for (const route of v1.routes.slice(before)) {
      serving.routes.push({
        ...route,
        path: mergePath("/v1", route.path),
        basePath: mergePath("/v1", route.basePath),
      });
    }
    dirty = true;
  };
  const onV1 = (path: string) => (routes: Routes) => {
    const before = v1.routes.length;
    v1.route(path, routes);
    publish(before);
  };
  const org = onV1("/orgs/:org");
  const github = () => import("./routes/github.ts");
  const mcp = () => import("./routes/mcp.ts");

  const specs: Spec[] = [
    {
      name: "sync",
      test: has(/\/sync(\/|$)/),
      load: () => import("./sync/route.ts").then((m) => m.syncRoutes),
      mount: org,
    },
    {
      name: "organization",
      test: has(/\/(members|plan)(\/|$)/),
      load: () =>
        import("./routes/organization.ts").then((m) => m.organizationRoutes),
      mount: org,
    },
    {
      name: "sso",
      test: has(/\/sso(\/|$)/),
      load: () => import("./routes/sso.ts").then((m) => m.ssoRoutes),
      mount: org,
    },
    {
      name: "groups",
      test: has(/\/groups(\/|$)|\/grants(\/|$)/),
      load: () => import("./routes/groups.ts").then((m) => m.groupRoutes),
      mount: org,
    },
    {
      name: "audit",
      test: has(/\/audit-events(\/|$)/),
      load: () => import("./routes/audit.ts").then((m) => m.auditRoutes),
      mount: org,
    },
    {
      name: "scim",
      test: has(/\/scim(\/|$)/),
      load: () => import("./routes/scim.ts").then((m) => m.scimRoutes),
      mount: org,
    },
    {
      name: "agents",
      test: has(/\/agents(\/|$)/),
      load: () => import("./routes/agents.ts").then((m) => m.agentRoutes),
      mount: org,
    },
    {
      name: "secrets",
      test: has(/\/secrets(\/|$)/),
      load: () => import("./routes/secrets.ts").then((m) => m.secretRoutes),
      mount: org,
    },
    {
      name: "mcp",
      test: has(/\/mcp-servers(\/|$)/),
      load: () => mcp().then((m) => m.mcpRoutes),
      mount: org,
    },
    {
      name: "cases",
      test: has(/\/(cases|files|ocr)(\/|$)/),
      load: () => import("./routes/cases.ts").then((m) => m.caseRoutes),
      mount: org,
    },
    {
      name: "github",
      test: has(/\/(github|builds)(\/|$)/),
      load: () => github().then((m) => m.githubRoutes),
      mount: org,
    },
    {
      name: "spending",
      test: has(/\/spending(\/|$)/),
      load: () => import("./routes/spending.ts").then((m) => m.spendingRoutes),
      mount: org,
    },
    {
      name: "billing",
      test: has(/\/billing(\/|$)/),
      load: () => import("./routes/billing.ts").then((m) => m.billingRoutes),
      mount: org,
    },
    {
      name: "guardrails",
      test: has(/\/(guardrails|guardrail-requests|network)(\/|$)/),
      load: () =>
        import("./routes/guardrails.ts").then((m) => m.guardrailRoutes),
      mount: org,
    },
    {
      name: "sandboxes",
      test: has(/\/sandboxes(\/|$)/),
      load: () => import("./routes/sandboxes.ts").then((m) => m.sandboxRoutes),
      mount: org,
    },
    {
      name: "settings",
      test: has(/\/(settings|defaults)(\/|$)/),
      load: () => import("./routes/settings.ts").then((m) => m.settingsRoutes),
      mount: org,
    },
    {
      name: "retention",
      test: has(/\/retention(\/|$)/),
      load: () =>
        import("./routes/retention.ts").then((m) => m.retentionRoutes),
      mount: org,
    },
    {
      name: "license",
      test: has(/\/license(\/|$)/),
      load: () => import("./routes/license.ts").then((m) => m.licenseRoutes),
      mount: org,
    },
    {
      name: "schedules",
      test: has(/\/schedules(\/|$)/),
      load: () => import("./routes/schedules.ts").then((m) => m.scheduleRoutes),
      mount: org,
    },
    {
      name: "webhooks",
      test: has(/\/webhooks(\/|$)/),
      load: () => import("./routes/webhooks.ts").then((m) => m.webhookRoutes),
      mount: org,
    },
    {
      name: "inbox",
      test: has(/\/inbox(\/|$)/),
      load: () => import("./routes/inbox.ts").then((m) => m.inboxRoutes),
      mount: org,
    },
    {
      name: "logs",
      test: has(/\/logs(\/|$)/),
      load: () => import("./routes/logs.ts").then((m) => m.logRoutes),
      mount: org,
    },
    {
      name: "runs",
      test: has(/\/runs(\/|$)/),
      load: () => import("./routes/runs.ts").then((m) => m.runRoutes),
      mount: org,
    },
    {
      name: "otel",
      test: has(/\/otel(\/|$)/),
      load: () => import("./routes/otel.ts").then((m) => m.otelRoutes),
      mount: org,
    },
    {
      name: "evals",
      test: has(/\/(eval-suites|eval-runs)(\/|$)/),
      load: () => import("./routes/evals.ts").then((m) => m.evalRoutes),
      mount: org,
    },
    {
      name: "memories",
      test: has(/\/memories(\/|$)/),
      load: () => import("./routes/memories.ts").then((m) => m.memoryRoutes),
      mount: org,
    },
    {
      name: "training",
      test: has(/\/training(\/|$)/),
      load: () =>
        import("./routes/training.ts").then((m) => {
          trainingTag = m.trainingTag;
          return m.trainingRoutes;
        }),
      mount: org,
    },
    {
      name: "models",
      test: has(/\/models(\/|$)/),
      load: () => import("./routes/models.ts").then((m) => m.modelRoutes),
      mount: org,
    },
    {
      name: "capture",
      test: has(/\/(capture|review-events)(\/|$)/),
      load: () => import("./routes/capture.ts").then((m) => m.captureRoutes),
      mount: org,
    },
    {
      name: "datasets",
      test: has(/\/(datasets|answer-fields)(\/|$)/),
      load: () => import("./routes/datasets.ts").then((m) => m.datasetRoutes),
      mount: org,
    },
    {
      name: "feedback",
      test: has(/\/feedback(\/|$)/),
      load: () => import("./routes/feedback.ts").then((m) => m.feedbackRoutes),
      mount: org,
    },
    {
      name: "home",
      test: has(/\/home(\/|$)/),
      load: () => import("./routes/home.ts").then((m) => m.homeRoutes),
      mount: org,
    },
    {
      name: "me",
      test: has(/\/me\//),
      load: () => import("./routes/me.ts").then((m) => m.meRoutes),
      mount: onV1("/me"),
    },
    {
      name: "mcpCallback",
      test: has(/\/mcp\/oauth\//),
      load: () => mcp().then((m) => m.mcpCallback),
      mount: onV1("/"),
    },
    {
      name: "githubCallbacks",
      test: has(/\/github\/(webhook|setup)(\/|$)/),
      load: () => github().then((m) => m.githubCallbacks),
      mount: onV1("/"),
    },
    {
      name: "autumn",
      test: has(/\/autumn\/webhook(\/|$)/),
      load: () => import("./routes/autumn.ts").then((m) => m.autumnWebhook),
      mount: onV1("/"),
    },
  ];

  const loading = new Map<string, Promise<unknown>>();
  const mounted = new Set<string>();
  // Two requests can mount different modules at once. A rebuild must see
  // every route pushed so far, so registration runs one at a time.
  let chain: Promise<void> = Promise.resolve();

  const registerNow = async (names: string[]) => {
    const chosen = specs.filter((spec) => names.includes(spec.name));
    const ready = await Promise.all(
      chosen.map((spec) => {
        let pending = loading.get(spec.name);
        if (!pending) {
          pending = spec.load();
          loading.set(spec.name, pending);
        }
        return pending.then((routes) => ({ spec, routes }));
      }),
    );
    for (const { spec, routes } of ready) {
      if (mounted.has(spec.name)) continue;
      mounted.add(spec.name);
      spec.mount(routesOf(routes));
    }
    if (dirty) {
      dirty = false;
      rebuild(serving);
    }
  };

  const register = (names: string[]) => {
    const run = chain.then(() => registerNow(names));
    chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };

  // Pages a navigation reads after the session. Started while that request
  // runs, so the page's own request finds them loaded or already loading.
  const NAV = [
    "sync",
    "organization",
    "groups",
    "agents",
    "cases",
    "billing",
    "license",
    "inbox",
    "home",
    "me",
    "feedback",
  ];

  let everything: Promise<void> | null = null;
  const mountAll = () => {
    everything ??= register(specs.map((spec) => spec.name));
    return everything;
  };

  return {
    mountFor(pathname: string) {
      // The document and the MCP server both dispatch into other routes.
      if (pathname.endsWith("/openapi.json") || /\/mcp$/.test(pathname))
        return mountAll();
      const names = specs
        .filter((spec) => spec.test(pathname))
        .map((s) => s.name);
      if (names.length === 0) return mountAll();
      return register(names);
    },
    mountAll,
    preloadNav: () => register(NAV),
    allMounted: () => mounted.size === specs.length,
  };
};
