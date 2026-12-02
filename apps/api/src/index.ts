import type { LogRecord } from "@preprocess/logs";

import type { app } from "./app.ts";
import type { Env, Job } from "./env.ts";
import type { jobs } from "./jobs.ts";
import type { OutboxMessage } from "./outbox.ts";

export { BuildQueue } from "./builds.ts";
export { Counter } from "./counter.ts";
export { RateLimiter } from "./rate-limit.ts";
export { Scheduler } from "./scheduler.ts";
export { McpService } from "./mcp.ts";
export { Platform } from "./platform.ts";
export { OrgSync } from "./sync/org-sync.ts";
export { SyncHealth } from "./sync/health.ts";

// The HTTP app, cron tasks and queue consumers load on first use, so the
// Worker's startup evaluates only the Durable Object classes above.
export default {
  async fetch(...args: Parameters<typeof app.fetch>) {
    const [request, env, ctx] = args;
    const { pathname } = new URL(request.url);
    // A session read is the first request on a new isolate. It answers
    // through the auth app, which does not load the product API.
    if (pathname === "/api/auth" || pathname.startsWith("/api/auth/")) {
      const { app } = await import("./auth-fetch.ts");
      return app.fetch(request, env, ctx);
    }
    const { app, routes, UNMOUNTED } = await import("./app.ts");
    // Health and the invitation preview mount nothing. Loading route modules
    // in that request's waitUntil spends the CPU that fails the request.
    const eager =
      pathname === "/" ||
      pathname === "/v1/sync/health" ||
      pathname === "/v1/audit/keys" ||
      pathname.startsWith("/api/invitations/");
    if (!eager) await routes.mountFor(pathname);
    let response = await app.fetch(request, env, ctx);
    // A GET that missed its prefix can be tried again. A write's body can
    // be read once, so a missed write prefix is a bug in the prefix list.
    if (
      response.headers.get(UNMOUNTED) &&
      (request.method === "GET" || request.method === "HEAD")
    ) {
      await response.body?.cancel();
      await routes.mountAll();
      response = await app.fetch(request, env, ctx);
    }
    if (response.headers.has(UNMOUNTED)) {
      const headers = new Headers(response.headers);
      headers.delete(UNMOUNTED);
      response = new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers,
      });
    }
    return response;
  },
  async scheduled(...args: Parameters<typeof jobs.scheduled>) {
    const { jobs } = await import("./jobs.ts");
    jobs.scheduled(...args);
  },
  async queue(...args: Parameters<typeof jobs.queue>) {
    const { jobs } = await import("./jobs.ts");
    return jobs.queue(...args);
  },
} satisfies ExportedHandler<Env, Job | OutboxMessage | LogRecord>;
