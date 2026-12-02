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
    const { app, routes, UNMOUNTED } = await import("./app.ts");
    const { pathname } = new URL(request.url);
    // Session reads are the first request on a new isolate, and the page's
    // reads follow them. Start those route modules now, so the page doesn't
    // wait out the whole import. Health probes and the other eager routes
    // mount nothing.
    const eager =
      pathname === "/" ||
      pathname === "/v1/sync/health" ||
      pathname === "/v1/audit/keys" ||
      pathname.startsWith("/api/invitations/");
    // Auth, including directory sync, is served by Better Auth. It mounts no
    // /v1 route module. A session read starts the modules the next page reads.
    if (pathname.startsWith("/api/auth")) {
      if (!pathname.includes("/scim/")) ctx?.waitUntil(routes.preloadNav());
    } else if (!eager) await routes.mountFor(pathname);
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
