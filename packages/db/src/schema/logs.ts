// Run logs live in R2 (design doc 09). Postgres keeps only these summaries,
// one row per case and one per deployment, updated by the LOGS queue's
// consumer as records arrive.

import {
  bigint,
  boolean,
  doublePrecision,
  index,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
} from "drizzle-orm/pg-core";

import { organization } from "./auth.ts";

export const logSubject = pgEnum("log_subject", ["case", "deployment"]);

export type LastError = { at: string; kind: string; message: string };

export const logSummaries = pgTable(
  "log_summaries",
  {
    organizationId: text()
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    subjectKind: logSubject().notNull(),
    subjectId: text().notNull(),
    events: bigint({ mode: "number" }).notNull().default(0),
    errors: bigint({ mode: "number" }).notNull().default(0),
    warnings: bigint({ mode: "number" }).notNull().default(0),
    lastError: jsonb().$type<LastError>(),
    firstAt: timestamp({ withTimezone: true }).notNull(),
    lastAt: timestamp({ withTimezone: true }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.organizationId, t.subjectKind, t.subjectId] }),
  ],
);

export type IndexedError = {
  message: string;
  why?: string;
  fix?: string;
  status?: number;
};

// The last days of agents' run log records, so the Logs tabs read a page
// from Postgres instead of listing R2. The LOGS queue's consumer writes every
// agent record here as well as to the log store; data over 4 KB stays in the
// log store only, marked truncated. R2 (or the Iceberg table) stays the
// record of everything.
export const runLogIndex = pgTable(
  "run_log_index",
  {
    organizationId: text()
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    id: text().notNull(),
    at: timestamp({ withTimezone: true, precision: 3 }).notNull(),
    agentId: text().notNull(),
    deploymentId: text(),
    caseId: text(),
    source: text().$type<"platform" | "agent">().notNull(),
    level: text().notNull(),
    kind: text().notNull(),
    message: text().notNull(),
    durationMs: doublePrecision(),
    traceId: text(),
    spanId: text(),
    error: jsonb().$type<IndexedError>(),
    data: text(),
    dataTruncated: boolean().notNull().default(false),
  },
  (t) => [
    primaryKey({ columns: [t.organizationId, t.id] }),
    index().on(t.organizationId, t.agentId, t.id),
    index().on(t.organizationId, t.caseId, t.id),
    index().on(t.at),
  ],
);

// From when an organization's index holds every agent record. since is set
// once a backfill from the log store has finished; a failed write to the
// index clears it and records when, so a window the index may miss is read
// from the log store until a backfill that started after the failure ends.
export const runLogCoverage = pgTable("run_log_coverage", {
  organizationId: text()
    .primaryKey()
    .references(() => organization.id, { onDelete: "cascade" }),
  since: timestamp({ withTimezone: true }),
  failedAt: timestamp({ withTimezone: true }),
});
