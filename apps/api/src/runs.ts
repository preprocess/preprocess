// Observability's runs (PRE-186): the runs index read across an agent or
// the organization, its health, and one run's trace, derived from the case's
// run capture (design doc 10). The capture holds every run of the case; each
// run starts at its running status event, so a run's events are the slice
// from its marker to the next. Owners, Admins and the Developers group.

import { withOrg } from "@preprocess/db/client";
import type { Tx } from "@preprocess/db/client";
import { agents } from "@preprocess/db/schema/access";
import { caseRuns, cases } from "@preprocess/db/schema/cases";
import {
  and,
  count,
  desc,
  eq,
  gte,
  ilike,
  inArray,
  lt,
  lte,
  max,
  or,
  sql,
} from "drizzle-orm";
import type { SQL } from "drizzle-orm";

import { requireDeveloper } from "./caller.ts";
import { expandContexts } from "./capture.ts";
import type { OrgVariables } from "./caller.ts";
import { ApiError, findAgent } from "./cases.ts";
import type { Env, RunCapture } from "./env.ts";

export const RUN_STATUSES = [
  "running",
  "waiting",
  "completed",
  "failed",
  "halted",
  "cancelled",
] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

export type RunFilter = {
  agent?: string | undefined;
  deployment?: string | undefined;
  status?: RunStatus[] | undefined;
  from?: string | undefined;
  to?: string | undefined;
  search?: string | undefined;
};

const runColumns = {
  id: caseRuns.id,
  number: caseRuns.number,
  caseId: caseRuns.caseId,
  caseTitle: cases.title,
  agentId: caseRuns.agentId,
  agentSlug: agents.slug,
  deploymentId: caseRuns.deploymentId,
  status: caseRuns.status,
  startedAt: caseRuns.startedAt,
  endedAt: caseRuns.endedAt,
  costMicroUsd: caseRuns.costMicroUsd,
  traceId: caseRuns.traceId,
};
type RunRow = {
  id: string;
  number: number;
  caseId: string;
  caseTitle: string | null;
  agentId: string;
  agentSlug: string;
  deploymentId: string;
  status: string;
  startedAt: Date;
  endedAt: Date | null;
  costMicroUsd: number;
  traceId: string;
};

const view = (row: RunRow, now = Date.now()) => ({
  id: row.id,
  number: row.number,
  caseId: row.caseId,
  caseTitle: row.caseTitle,
  agentId: row.agentId,
  agentSlug: row.agentSlug,
  deploymentId: row.deploymentId,
  status: row.status as RunStatus,
  startedAt: row.startedAt.toISOString(),
  endedAt: row.endedAt?.toISOString() ?? null,
  durationMs: Math.max(
    0,
    (row.endedAt?.getTime() ?? now) - row.startedAt.getTime(),
  ),
  costMicroUsd: row.costMicroUsd,
  traceId: row.traceId,
});
export type RunView = ReturnType<typeof view>;

const escapeLike = (value: string) => value.replace(/[\\%_]/g, (c) => "\\" + c);

// The filter's conditions; an unknown agent matches nothing.
const conditions = async (tx: Tx, filter: RunFilter) => {
  const where: (SQL | undefined)[] = [];
  if (filter.agent) {
    const agent = await findAgent(tx, filter.agent);
    where.push(eq(caseRuns.agentId, agent?.id ?? ""));
  }
  if (filter.deployment)
    where.push(eq(caseRuns.deploymentId, filter.deployment));
  if (filter.status?.length)
    where.push(inArray(caseRuns.status, filter.status));
  if (filter.from) where.push(gte(caseRuns.startedAt, new Date(filter.from)));
  if (filter.to) where.push(lt(caseRuns.startedAt, new Date(filter.to)));
  const search = filter.search?.trim();
  if (search) {
    const prefix = escapeLike(search) + "%";
    where.push(
      or(
        ilike(cases.title, "%" + escapeLike(search) + "%"),
        ilike(caseRuns.id, prefix),
        ilike(caseRuns.caseId, prefix),
        ilike(caseRuns.traceId, prefix),
      ),
    );
  }
  return and(...where);
};

const decodeCursor = (cursor: string) => {
  try {
    const [at, id] = JSON.parse(atob(cursor)) as [unknown, unknown];
    if (
      typeof at === "string" &&
      typeof id === "string" &&
      !isNaN(Date.parse(at))
    )
      return { at: new Date(at), id };
  } catch {
    // reported below
  }
  throw new ApiError(400, "invalid_request", "Bad cursor.");
};

// GET /runs: newest first, a page at a time.
export const listRuns = (
  env: Env,
  vars: OrgVariables,
  filter: RunFilter,
  page: { cursor?: string | undefined; limit: number },
) =>
  withOrg(env, vars.org, async (tx) => {
    await requireDeveloper(tx, vars.caller);
    const before = page.cursor ? decodeCursor(page.cursor) : null;
    const rows = await tx
      .select(runColumns)
      .from(caseRuns)
      .innerJoin(cases, eq(cases.id, caseRuns.caseId))
      .innerJoin(agents, eq(agents.id, caseRuns.agentId))
      .where(
        and(
          await conditions(tx, filter),
          // The lte bound lets the started_at index seek to the cursor.
          before
            ? and(
                lte(caseRuns.startedAt, before.at),
                or(
                  lt(caseRuns.startedAt, before.at),
                  lt(caseRuns.id, before.id),
                ),
              )
            : undefined,
        ),
      )
      .orderBy(desc(caseRuns.startedAt), desc(caseRuns.id))
      .limit(page.limit + 1);
    const items = rows.slice(0, page.limit);
    const last = items.at(-1);
    return {
      items: items.map((row) => view(row)),
      cursor:
        rows.length > page.limit && last
          ? btoa(JSON.stringify([last.startedAt.toISOString(), last.id]))
          : null,
    };
  });

// GET /runs/health: the strip over the filter. Durations count ended runs.
export const runHealth = (env: Env, vars: OrgVariables, filter: RunFilter) =>
  withOrg(env, vars.org, async (tx) => {
    await requireDeveloper(tx, vars.caller);
    const duration = sql`extract(epoch from (${caseRuns.endedAt} - ${caseRuns.startedAt})) * 1000`;
    const query = tx
      .select({
        runs: count(),
        failed: sql<number>`count(*) filter (where ${caseRuns.status} = 'failed')::int`,
        medianMs: sql<
          string | null
        >`percentile_cont(0.5) within group (order by ${duration}) filter (where ${caseRuns.endedAt} is not null)`,
        p95Ms: sql<
          string | null
        >`percentile_cont(0.95) within group (order by ${duration}) filter (where ${caseRuns.endedAt} is not null)`,
        costMicroUsd: sql<string>`coalesce(sum(${caseRuns.costMicroUsd}), 0)`,
      })
      .from(caseRuns)
      .$dynamic();
    // Only a search reads the case's title.
    const [row] = await (
      filter.search?.trim()
        ? query.innerJoin(cases, eq(cases.id, caseRuns.caseId))
        : query
    ).where(await conditions(tx, filter));
    const ms = (v: string | null | undefined) =>
      v === null || v === undefined ? null : Math.round(Number(v));
    return {
      runs: row?.runs ?? 0,
      failed: Number(row?.failed ?? 0),
      medianMs: ms(row?.medianMs),
      p95Ms: ms(row?.p95Ms),
      costMicroUsd: Number(row?.costMicroUsd ?? 0),
    };
  });

// GET /cases/{id}/runs: a case's runs, oldest first, for the case room.
export const caseRunIds = (env: Env, vars: OrgVariables, caseId: string) =>
  withOrg(env, vars.org, async (tx) => {
    await requireDeveloper(tx, vars.caller);
    const [found] = await tx
      .select({ id: cases.id })
      .from(cases)
      .where(eq(cases.id, caseId));
    if (!found) throw new ApiError(404, "not_found", "No such case.");
    return tx
      .select({
        id: caseRuns.id,
        number: caseRuns.number,
        status: caseRuns.status,
      })
      .from(caseRuns)
      .where(eq(caseRuns.caseId, caseId))
      .orderBy(caseRuns.number);
  });

// For run logs: the run each record of a case belongs to, by time.
export const runsOfCases = async (tx: Tx, caseIds: string[]) => {
  if (!caseIds.length)
    return new Map<string, { id: string; startedAt: Date }[]>();
  const rows = await tx
    .select({
      id: caseRuns.id,
      caseId: caseRuns.caseId,
      startedAt: caseRuns.startedAt,
    })
    .from(caseRuns)
    .where(inArray(caseRuns.caseId, caseIds))
    .orderBy(desc(caseRuns.startedAt));
  const byCase = new Map<string, { id: string; startedAt: Date }[]>();
  for (const row of rows)
    byCase.set(row.caseId, [...(byCase.get(row.caseId) ?? []), row]);
  return byCase;
};

// Records land a little before the run's row when clocks differ.
const SKEW_MS = 60_000;
export const runAt = (
  runs: { id: string; startedAt: Date }[] | undefined,
  at: string,
) => {
  const t = Date.parse(at) + SKEW_MS;
  return (
    runs?.find((r) => r.startedAt.getTime() <= t)?.id ??
    runs?.at(-1)?.id ??
    null
  );
};

/* Trace */

type Event = RunCapture["events"][number];
export type StepKind =
  | "run"
  | "ocr"
  | "model"
  | "tool"
  | "mcp"
  | "decide"
  | "approval"
  | "answer"
  | "error";

export type Step = {
  id: string;
  parentId: string | null;
  kind: StepKind;
  name: string;
  // Milliseconds from the run's start; duration null while it waits.
  startMs: number;
  durationMs: number | null;
  status: "passed" | "failed" | "waiting";
  error: string | null;
  retry: number | null;
  tokensIn: number | null;
  tokensOut: number | null;
  costMicroUsd: number | null;
  stopReason: string | null;
  server: string | null;
  input: string | null;
  output: string | null;
};

const BLOCK_LIMIT = 8_192;
const block = (value: unknown): string | null => {
  if (value === undefined || value === null) return null;
  const text =
    typeof value === "string" ? value : JSON.stringify(value, null, 2);
  return text.length > BLOCK_LIMIT ? text.slice(0, BLOCK_LIMIT) + "…" : text;
};
const str = (value: unknown) => (typeof value === "string" ? value : null);
const num = (value: unknown) => (typeof value === "number" ? value : null);

const isRunStart = (e: Event) =>
  e.kind === "case.event" &&
  e.data.type === "status" &&
  e.data.status === "running";

// The events of run `number` when `latest` is the case's newest run.
// Retention drops a closed case's events, so markers count from the newest.
export const runEvents = (events: Event[], number: number, latest: number) => {
  const markers = events.flatMap((e, i) => (isRunStart(e) ? [i] : []));
  const index = markers.length - 1 - (latest - number);
  if (index < 0) return null;
  const start = index === 0 ? 0 : markers[index]!;
  const end = markers[index + 1] ?? events.length;
  return events.slice(start, end);
};

type Usage = {
  input?: number;
  output?: number;
  cacheRead?: number;
  cost?: { total?: number };
};

export const deriveSteps = (
  events: Event[],
  run: {
    number: number;
    status: RunStatus;
    startedAt: Date;
    endedAt: Date | null;
  },
  now = Date.now(),
): Step[] => {
  const t0 = run.startedAt.getTime();
  const at = (e: Event) => Math.max(0, Date.parse(e.at) - t0);
  const end = (run.endedAt?.getTime() ?? now) - t0;
  const blank = {
    error: null,
    retry: null,
    tokensIn: null,
    tokensOut: null,
    costMicroUsd: null,
    stopReason: null,
    server: null,
    input: null,
    output: null,
  };
  const root: Step = {
    ...blank,
    id: "spn_run",
    parentId: null,
    kind: "run",
    name: "Run " + run.number,
    startMs: 0,
    durationMs: run.status === "running" ? null : end,
    status:
      run.status === "running" || run.status === "waiting"
        ? "waiting"
        : run.status === "completed"
          ? "passed"
          : "failed",
  };
  const steps: Step[] = [root];
  // A step's span id names the capture event that opened it.
  let current = 0;
  const add = (step: Omit<Step, "id">) => {
    const full = { ...step, id: "spn_" + current };
    steps.push(full);
    return full;
  };
  const models = new Map<unknown, Step>();
  let lastModel: Step | null = null;
  const callers = new Map<string, Step>();
  const tools = new Map<string, Step>();
  const open: Step[] = [];
  const approvals = new Map<string, Step>();
  for (const e of events) {
    const d = e.data;
    current = e.seq;
    switch (e.kind) {
      case "model.request": {
        const messages = (d.context as { messages?: unknown[] } | undefined)
          ?.messages;
        const step = add({
          ...blank,
          parentId: root.id,
          kind: "model",
          name: str(d.model) ?? "model",
          startMs: at(e),
          durationMs: null,
          status: "waiting",
          input: block(messages?.at(-1)),
        });
        models.set(d.turn, step);
        lastModel = step;
        break;
      }
      case "model.response":
      case "model.error": {
        const step = models.get(d.turn);
        if (!step) break;
        const usage = (d.usage ?? {}) as Usage;
        const message = d.message as
          { content?: unknown; errorMessage?: string } | undefined;
        const failed = e.kind === "model.error" || d.stopReason === "error";
        step.durationMs = num(d.ms) ?? at(e) - step.startMs;
        step.status = failed ? "failed" : "passed";
        step.stopReason = str(d.stopReason);
        step.tokensIn = num(usage.input);
        step.tokensOut = num(usage.output);
        step.costMicroUsd =
          usage.cost?.total === undefined
            ? null
            : Math.round(usage.cost.total * 1e6);
        step.output = block(message?.content);
        if (failed) step.error = str(d.error) ?? message?.errorMessage ?? null;
        if (Array.isArray(message?.content))
          for (const part of message.content as {
            type?: string;
            id?: string;
          }[])
            if (part.type === "toolCall" && part.id) callers.set(part.id, step);
        break;
      }
      case "tool.call": {
        const callId = String(d.callId);
        const step = add({
          ...blank,
          parentId: (callers.get(callId) ?? lastModel ?? root).id,
          kind: "tool",
          name: str(d.name) ?? "tool",
          startMs: at(e),
          durationMs: null,
          status: "waiting",
          input: block(d.input),
        });
        tools.set(callId, step);
        open.push(step);
        break;
      }
      case "tool.result": {
        const callId = String(d.callId);
        const first = tools.get(callId);
        if (!first) break;
        const ms = num(d.ms) ?? 0;
        const attempt = num(d.attempt);
        const failed = Boolean(d.isError || d.threw);
        const step =
          attempt && first.durationMs !== null
            ? add({
                ...first,
                parentId: first.parentId,
                startMs: Math.max(0, at(e) - ms),
                retry: attempt,
              })
            : first;
        step.durationMs = ms;
        step.status = failed ? "failed" : "passed";
        step.output = block(d.output);
        step.error = failed ? (block(d.output) ?? "error") : null;
        const i = open.indexOf(first);
        if (i >= 0) open.splice(i, 1);
        break;
      }
      case "mcp.call": {
        const failed = Boolean(d.error);
        add({
          ...blank,
          parentId: (open.at(-1) ?? lastModel ?? root).id,
          kind: "mcp",
          name: str(d.server) ?? "mcp",
          startMs: at(e),
          durationMs: 0,
          status: failed ? "failed" : "passed",
          server: str(d.server),
        });
        break;
      }
      case "decide": {
        const usage = (d.usage ?? {}) as {
          inputTokens?: number;
          outputTokens?: number;
        };
        add({
          ...blank,
          parentId: (lastModel ?? root).id,
          kind: "decide",
          name: str(d.path) ?? "decide",
          startMs: at(e),
          durationMs: 0,
          status: "passed",
          tokensIn: num(usage.inputTokens),
          tokensOut: num(usage.outputTokens),
          costMicroUsd: num(d.costMicroUsd),
          output: block(d.picks),
        });
        break;
      }
      case "ocr": {
        const failed = d.error !== undefined;
        add({
          ...blank,
          parentId: root.id,
          kind: "ocr",
          name: str(d.fileId) ?? "ocr",
          startMs: at(e),
          durationMs: 0,
          status: failed ? "failed" : "passed",
          costMicroUsd: num(d.costMicroUsd),
          error: failed ? String(d.error) : null,
        });
        break;
      }
      case "schema.answer": {
        const results = Array.isArray(d.results)
          ? (d.results as { path?: string; result?: string }[])
          : [];
        add({
          ...blank,
          parentId: (lastModel ?? root).id,
          kind: "answer",
          name: results.flatMap((r) => (r.path ? [r.path] : [])).join(", "),
          startMs: at(e),
          durationMs: 0,
          status: results.some((r) => r.result && r.result !== "ok")
            ? "failed"
            : "passed",
          output: block(d.results),
        });
        break;
      }
      case "approval.requested": {
        const step = add({
          ...blank,
          parentId: root.id,
          kind: "approval",
          name: str(d.target) || str(d.level) || "approval",
          startMs: at(e),
          durationMs: null,
          status: "waiting",
          input: block(d.payload),
        });
        approvals.set(String(d.id), step);
        break;
      }
      case "approval.decided": {
        const step = approvals.get(String(d.id));
        if (!step) break;
        step.durationMs = at(e) - step.startMs;
        step.status = d.status === "approved" ? "passed" : "failed";
        break;
      }
      case "case.failed":
      case "case.halted":
        add({
          ...blank,
          parentId: root.id,
          kind: "error",
          name: str(d.reason) ?? e.kind,
          startMs: at(e),
          durationMs: 0,
          status: "failed",
          error: str(d.reason),
        });
        break;
      default:
        break;
    }
  }
  return steps;
};

const runtime = (env: Env) => {
  if (!env.RUNTIME)
    throw new ApiError(503, "unavailable", "The case runtime is not running.");
  return env.RUNTIME;
};

// GET /runs/{id}: the run and its trace, or why there is none.
export const readTrace = async (
  env: Env,
  vars: OrgVariables,
  runId: string,
) => {
  const found = await withOrg(env, vars.org, async (tx) => {
    await requireDeveloper(tx, vars.caller);
    const [row] = await tx
      .select({ ...runColumns, capturePurgedAt: cases.capturePurgedAt })
      .from(caseRuns)
      .innerJoin(cases, eq(cases.id, caseRuns.caseId))
      .innerJoin(agents, eq(agents.id, caseRuns.agentId))
      .where(eq(caseRuns.id, runId));
    if (!row) return null;
    const [latest] = await tx
      .select({ number: max(caseRuns.number) })
      .from(caseRuns)
      .where(eq(caseRuns.caseId, row.caseId));
    return { row, runs: latest?.number ?? row.number };
  });
  if (!found) throw new ApiError(404, "not_found", "No such run.");
  const { row, runs } = found;
  const run = { ...view(row), runs };
  // Retention deleted the capture after this run ended.
  const purgedAt =
    row.capturePurgedAt && row.endedAt && row.capturePurgedAt >= row.endedAt
      ? row.capturePurgedAt.toISOString()
      : null;
  if (purgedAt) return { run, purgedAt, steps: null };
  const key = {
    organizationId: vars.org,
    agentId: row.agentId,
    caseId: row.caseId,
  };
  // A run still going lives only in the case's Durable Object; read once,
  // with what was last stored if the object can't answer.
  const live =
    row.status === "running" && row.number === runs
      ? await runtime(env)
          .getCase(key)
          .then((view) => (view as { capture?: Event[] } | null)?.capture)
          .catch(() => undefined)
      : undefined;
  const events = live ?? (await runtime(env).readCapture(key))?.events;
  const slice = events
    ? runEvents(expandContexts(events), row.number, runs)
    : null;
  return {
    run,
    purgedAt: null,
    steps: deriveSteps(slice ?? [], {
      number: row.number,
      status: row.status as RunStatus,
      startedAt: row.startedAt,
      endedAt: row.endedAt,
    }),
  };
};
