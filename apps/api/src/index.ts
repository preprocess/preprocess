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
    const { app } = await import("./app.ts");
    return app.fetch(...args);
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
