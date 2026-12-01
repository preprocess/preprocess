import { initLogs, logFailure, sendProductEvents } from "@preprocess/logs";
import type { LogRecord } from "@preprocess/logs";

import {
  identifyAllOrganizations,
  isProductMessage,
  type ProductMessage,
} from "./analytics.ts";
import { anchorAll } from "./audit-anchor.ts";
import { reportDaily, reportUsage } from "./billing.ts";
import { runPlanChanges } from "./plan-change.ts";
import { resumePurges, runPurgeJob } from "./purge.ts";
import { closeSilentSandboxes } from "./sandbox.ts";
import { collectSandboxLayers } from "./sandbox-layers.ts";
import { startQueuedCase } from "./cases.ts";
import type { Env, Job } from "./env.ts";
import { reportDeadLetters } from "./dead-letters.ts";
import { deleteExpiredIdempotencyKeys } from "./idempotency.ts";
import { heartbeat } from "./heartbeat.ts";
import { sweepOutbox } from "./outbox.ts";
import type { OutboxMessage } from "./outbox.ts";
import { sendNotice } from "./notify.ts";
import { deliverWebhook } from "./webhooks.ts";
import { sweepRetention } from "./retention.ts";
import { backfillIndex, trimIndex } from "./log-index.ts";
import { ingestLogs, sendLogs } from "./logs.ts";
import { startQueuedEval } from "./evals.ts";
import { exportLogs, type OtelRetry } from "./otel.ts";
import { pokeSync } from "./sync/publish.ts";

// A cron task or queue batch that fails is an error event, like a failed
// request.
const watch = (
  ctx: ExecutionContext,
  operation: string,
  promise: Promise<unknown>,
) =>
  ctx.waitUntil(
    promise.catch((error: unknown) => {
      console.error(error);
      logFailure(operation, error, (p) => ctx.waitUntil(p));
    }),
  );

export const jobs = {
  scheduled(controller, env, ctx) {
    initLogs("api", (records) => sendLogs(env, records), env);
    // Every minute: re-send outbox rows a failed queue send left behind.
    // Every minute, too: report metered usage to billing, send again deleted
    // organizations' purges that stalled, close the awake intervals of
    // sandboxes gone silent, report dead-letter queues that hold messages,
    // warn about or apply moves down to Free (our cloud only), and fill the
    // run log index for organizations it doesn't cover yet.
    if (controller.cron === "* * * * *") {
      watch(
        ctx,
        "cron.outbox",
        sweepOutbox(env).then(() => heartbeat(env, "tick")),
      );
      watch(ctx, "cron.usage", reportUsage(env));
      watch(ctx, "cron.purges", resumePurges(env));
      watch(ctx, "cron.sandboxes", closeSilentSandboxes(env));
      watch(ctx, "cron.dead-letters", reportDeadLetters(env));
      watch(ctx, "cron.log-index", backfillIndex(env));
      watch(
        ctx,
        "cron.plan-changes",
        runPlanChanges(env, new Date(controller.scheduledTime)),
      );
      return;
    }
    // 00:20 UTC: sign and store yesterday's audit chain for every
    // organization, forget expired idempotency keys, delete what is past each
    // organization's retention periods, collect custom sandbox layers no live
    // deployment names, and report yesterday's storage and, on the first,
    // last month's active seats, and drop run log index rows past its days.
    const now = new Date(controller.scheduledTime);
    watch(ctx, "cron.sandbox-layers", collectSandboxLayers(env, now));
    watch(ctx, "cron.audit-anchor", anchorAll(env, now));
    watch(ctx, "cron.analytics-groups", identifyAllOrganizations(env));
    watch(ctx, "cron.idempotency", deleteExpiredIdempotencyKeys(env));
    watch(ctx, "cron.retention", sweepRetention(env, now));
    watch(ctx, "cron.log-index-trim", trimIndex(env, now));
    watch(ctx, "cron.daily-usage", reportDaily(env, now));
  },
  async queue(
    batch: MessageBatch<
      Job | OutboxMessage | LogRecord | OtelRetry | ProductMessage
    >,
    env: Env,
    ctx: ExecutionContext,
  ) {
    initLogs("api", (records) => sendLogs(env, records), env);
    try {
      await consume(batch, env, ctx);
    } catch (error) {
      logFailure(`queue.${queueKind(batch.queue)}`, error, (p) =>
        ctx.waitUntil(p),
      );
      throw error;
    }
  },
} satisfies ExportedHandler<Env, Job | OutboxMessage | LogRecord>;

// preprocess-<kind>-<stage> to <kind>.
const queueKind = (queue: string) => queue.split("-")[1] ?? queue;

const consume = async (
  batch: MessageBatch<
    Job | OutboxMessage | LogRecord | OtelRetry | ProductMessage
  >,
  env: Env,
  ctx: ExecutionContext,
) => {
  if (batch.queue.startsWith("preprocess-logs-")) {
    // Product events (analytics.ts) go to PostHog first, each acked once
    // sent, so a failed send retries only those.
    const product = batch.messages.filter((m) => isProductMessage(m.body));
    if (product.length) {
      try {
        await sendProductEvents(
          env,
          product.map((m) => (m.body as ProductMessage).product),
        );
        for (const m of product) m.ack();
      } catch (error) {
        console.error(
          JSON.stringify({
            event: "product.send_failed",
            error: String(error),
          }),
        );
        for (const m of product) m.retry({ delaySeconds: 30 });
      }
    }
    // A failed store write retries the whole batch; a failed export
    // retries only the export.
    const logs = batch.messages.filter((m) => !isProductMessage(m.body));
    const bodies = logs.map((m) => m.body as LogRecord | OtelRetry);
    const fresh = bodies.filter((b): b is LogRecord => !("otelRetry" in b));
    if (fresh.length) await ingestLogs(env, fresh);
    await exportLogs(env, [
      ...fresh.map((record) => ({ otelRetry: 0, record })),
      ...bodies.filter((b): b is OtelRetry => "otelRetry" in b),
    ]);
    for (const m of logs) m.ack();
    return;
  }
  if (batch.queue.startsWith("preprocess-cases-")) {
    // A start that throws is retried by the queue.
    for (const message of batch.messages as Message<OutboxMessage>[]) {
      if (message.body.kind === "eval.start")
        await startQueuedEval(env, message.body);
      else {
        await startQueuedCase(env, message.body);
        ctx.waitUntil(heartbeat(env, "case"));
        ctx.waitUntil(pokeSync(env, message.body.organizationId));
      }
      message.ack();
    }
    return;
  }
  if (batch.queue.startsWith("preprocess-emails-")) {
    for (const message of batch.messages as Message<OutboxMessage>[]) {
      try {
        await sendNotice(env, message.body);
        message.ack();
      } catch (error) {
        console.error(
          JSON.stringify({ event: "notice.failed", error: String(error) }),
        );
        message.retry();
      }
    }
    return;
  }
  if (batch.queue.startsWith("preprocess-webhooks-")) {
    for (const message of batch.messages as Message<OutboxMessage>[]) {
      const retryIn = await deliverWebhook(env, message.body);
      if (retryIn === null) message.ack();
      else message.retry({ delaySeconds: retryIn });
    }
    return;
  }
  for (const message of batch.messages as Message<Job>[]) {
    const job = message.body;
    if ("kind" in job) {
      await runPurgeJob(env, job);
      message.ack();
      continue;
    }
    // A job's result goes to R2 under its organization.
    await env.FILES.put(
      `${job.organizationId}/jobs/${job.id}.json`,
      JSON.stringify({
        ...job,
        status: "done",
        finishedAt: new Date().toISOString(),
      }),
      { httpMetadata: { contentType: "application/json" } },
    );
    message.ack();
  }
};
