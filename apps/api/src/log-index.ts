// The run log index (design doc 09): the last days of agents' run log
// records in Postgres, so a page of the Logs tabs is one index read instead of
// listing R2. The log store stays the record of everything; the index answers
// a query only when the organization's coverage holds its whole window, and
// the log store answers everything else, so no window returns partial results.

import { orgId, type Tx, withOrg, withoutOrg } from "@preprocess/db/client";
import { organization } from "@preprocess/db/schema/auth";
import { runLogCoverage, runLogIndex } from "@preprocess/db/schema/logs";
import type { LogRecord } from "@preprocess/logs";
import { and, desc, eq, gte, inArray, isNull, lt, lte, sql } from "drizzle-orm";

import type { Env } from "./env.ts";
import { type LogQuery, logStore, range } from "./logs.ts";

const DAY = 86_400_000;
// A day more than the Logs tabs' default week, so a week always fits.
export const INDEX_DAYS = 8;
// Data larger than this stays in the log store; opening the row fetches it.
export const DATA_CAP = 4096;
// Organizations backfilled per minute.
const BACKFILLS = 5;

export type IndexedRecord = LogRecord & { dataTruncated?: boolean };

const row = (r: LogRecord) => {
  const truncated = new TextEncoder().encode(r.data).byteLength > DATA_CAP;
  return {
    organizationId: r.organizationId,
    id: r.id,
    at: new Date(r.at),
    agentId: r.agentId!,
    deploymentId: r.deploymentId,
    caseId: r.caseId,
    source: r.source,
    level: r.level,
    kind: r.kind,
    message: r.message,
    durationMs: r.durationMs,
    traceId: r.traceId,
    spanId: r.spanId,
    error: r.error,
    data: truncated ? null : r.data,
    dataTruncated: truncated,
  };
};

const insert = (env: Env, org: string, records: LogRecord[]) =>
  withOrg(env, orgId(org), async (tx) => {
    for (let i = 0; i < records.length; i += 500)
      await tx
        .insert(runLogIndex)
        .values(records.slice(i, i + 500).map(row))
        .onConflictDoNothing();
  });

const orgExists = (env: Env, org: string) =>
  withoutOrg(
    env,
    "run log index: whether an organization still exists",
    async (tx) =>
      (
        await tx
          .select({ id: organization.id })
          .from(organization)
          .where(eq(organization.id, org))
      ).length > 0,
  );

// The LOGS queue's consumer: every agent record into the index. A failed
// write clears the organization's coverage, so its reads go to the log store
// until a later backfill; if even that fails, the batch throws to be retried,
// and the log store and the index both take a record twice without a
// duplicate.
export const indexLogs = async (env: Env, records: LogRecord[]) => {
  const byOrg = new Map<string, LogRecord[]>();
  for (const r of records)
    if (r.agentId)
      byOrg.set(r.organizationId, [...(byOrg.get(r.organizationId) ?? []), r]);
  for (const [org, rows] of byOrg) {
    try {
      await insert(env, org, rows);
    } catch (error) {
      console.error("run log index", org, error);
      try {
        const failedAt = new Date();
        await withOrg(env, orgId(org), (tx) =>
          tx
            .insert(runLogCoverage)
            .values({ organizationId: org, since: null, failedAt })
            .onConflictDoUpdate({
              target: runLogCoverage.organizationId,
              set: { since: null, failedAt },
            }),
        );
      } catch (cleared) {
        if (await orgExists(env, org)) throw cleared;
      }
    }
  }
};

// A page from the index, or null when the index can't answer the query
// whole: a free-text search (data over the cap isn't in the index), records
// that aren't agents' (only those are indexed), or a window that starts before
// the organization's coverage or the index's days.
export const queryIndex = async (
  env: Env,
  q: LogQuery,
  now = new Date(),
): Promise<{ records: IndexedRecord[]; cursor: string | null } | null> => {
  if (q.search || !(q.agents || q.agentId)) return null;
  const { from, to } = range(q);
  if (from.getTime() < now.getTime() - INDEX_DAYS * DAY) return null;
  return withOrg(env, orgId(q.organizationId), async (tx) => {
    const [coverage] = await tx
      .select({ since: runLogCoverage.since })
      .from(runLogCoverage)
      .where(eq(runLogCoverage.organizationId, q.organizationId));
    if (!coverage?.since || coverage.since > from) return null;
    const rows = await tx
      .select()
      .from(runLogIndex)
      .where(
        and(
          eq(runLogIndex.organizationId, q.organizationId),
          gte(runLogIndex.at, from),
          lte(runLogIndex.at, to),
          q.agentId ? eq(runLogIndex.agentId, q.agentId) : undefined,
          q.deploymentId
            ? eq(runLogIndex.deploymentId, q.deploymentId)
            : undefined,
          q.caseId ? eq(runLogIndex.caseId, q.caseId) : undefined,
          q.level ? eq(runLogIndex.level, q.level) : undefined,
          q.cursor ? lt(runLogIndex.id, q.cursor) : undefined,
        ),
      )
      .orderBy(desc(runLogIndex.id))
      .limit(q.limit + 1);
    const records = rows.slice(0, q.limit).map((r): IndexedRecord => ({
      id: r.id,
      at: r.at.toISOString(),
      organizationId: r.organizationId,
      agentId: r.agentId,
      deploymentId: r.deploymentId,
      caseId: r.caseId,
      source: r.source,
      level: r.level as LogRecord["level"],
      kind: r.kind,
      message: r.message,
      durationMs: r.durationMs,
      traceId: r.traceId,
      spanId: r.spanId,
      error: r.error,
      data: r.data ?? "{}",
      ...(r.dataTruncated && { dataTruncated: true }),
    }));
    return {
      records,
      cursor: rows.length > q.limit ? records.at(-1)!.id : null,
    };
  });
};

// An indexed row, for opening it.
export const indexedRow = (tx: Tx, id: string) =>
  tx
    .select({
      id: runLogIndex.id,
      at: runLogIndex.at,
      agentId: runLogIndex.agentId,
      caseId: runLogIndex.caseId,
    })
    .from(runLogIndex)
    .where(eq(runLogIndex.id, id))
    .then((rows) => rows[0] ?? null);

// One record whole from the log store, for a row whose data the index cut.
export const fullRecord = async (
  env: Env,
  org: string,
  found: { id: string; at: Date; agentId: string; caseId: string | null },
) => {
  const at = found.at.toISOString();
  const page = await logStore(env).query({
    organizationId: org,
    agentId: found.agentId,
    ...(found.caseId && { caseId: found.caseId }),
    from: at,
    to: at,
    limit: 500,
  });
  return page.records.find((r) => r.id === found.id) ?? null;
};

// Every minute: fill the index from the log store for a few organizations it
// doesn't cover, then mark each covered from the start of the index's days,
// unless a write to its index failed after the backfill started.
export const backfillIndex = async (env: Env, now = new Date()) => {
  const due = await withoutOrg(
    env,
    "run log index: organizations not covered yet",
    (tx) =>
      tx
        .select({ id: organization.id })
        .from(organization)
        .leftJoin(
          runLogCoverage,
          eq(runLogCoverage.organizationId, organization.id),
        )
        .where(isNull(runLogCoverage.since))
        .limit(BACKFILLS),
  );
  for (const { id: org } of due) {
    const started = new Date();
    const from = new Date(now.getTime() - INDEX_DAYS * DAY);
    try {
      let cursor: string | undefined;
      do {
        const page = await logStore(env).query({
          organizationId: org,
          agents: true,
          from: from.toISOString(),
          to: started.toISOString(),
          limit: 500,
          ...(cursor && { cursor }),
        });
        if (page.records.length) await insert(env, org, page.records);
        cursor = page.cursor ?? undefined;
      } while (cursor);
      await withOrg(env, orgId(org), (tx) =>
        tx
          .insert(runLogCoverage)
          .values({ organizationId: org, since: from })
          .onConflictDoUpdate({
            target: runLogCoverage.organizationId,
            set: { since: from, failedAt: null },
            setWhere: sql`${runLogCoverage.failedAt} is null or ${runLogCoverage.failedAt} < ${started}`,
          }),
      );
    } catch (error) {
      console.error("run log index backfill", org, error);
    }
  }
};

// Daily: drop rows past the index's days, across organizations.
export const trimIndex = (env: Env, now = new Date()) =>
  withoutOrg(env, "run log index: rows past the index's days", (tx) =>
    tx
      .delete(runLogIndex)
      .where(lt(runLogIndex.at, new Date(now.getTime() - INDEX_DAYS * DAY))),
  );

// A case's rows, when retention deletes its logs.
export const purgeIndexedCases = (tx: Tx, caseIds: string[]) =>
  tx.delete(runLogIndex).where(inArray(runLogIndex.caseId, caseIds));
