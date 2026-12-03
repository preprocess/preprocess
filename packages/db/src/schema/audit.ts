// The audit chain (design doc 02): append-only, hash-chained per organization,
// written in the same transaction as the action. No foreign keys, so audit rows
// outlive cases and organizations.

import {
  bigint,
  boolean,
  foreignKey,
  index,
  integer,
  inet,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
} from "drizzle-orm/pg-core";

import { organization } from "./auth.ts";
import { bytea } from "./columns.ts";

export const auditActor = pgEnum("audit_actor", [
  "person",
  "agent",
  "api_key",
  "platform",
]);

export const auditEvents = pgTable(
  "audit_events",
  {
    organizationId: text().notNull(),
    seq: bigint({ mode: "number" }).notNull(),
    id: text().notNull().unique(),
    occurredAt: timestamp({ withTimezone: true, precision: 6 }).notNull(),
    actorType: auditActor().notNull(),
    actorId: text().notNull(),
    onBehalfOf: text(),
    action: text().notNull(),
    targetType: text(),
    targetId: text(),
    caseId: text(),
    requestId: text(),
    ip: inet(),
    data: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    prevHash: bytea().notNull(),
    hash: bytea().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.organizationId, t.seq] }),
    index().on(t.organizationId, t.occurredAt),
    index().on(t.organizationId, t.caseId),
  ],
);

export const auditHeads = pgTable("audit_heads", {
  organizationId: text().primaryKey(),
  seq: bigint({ mode: "number" }).notNull(),
  hash: bytea().notNull(),
  // The day of the last signed manifest, so the daily job finds empty days.
  anchoredThrough: text(),
});

// Not tenant-scoped; written by the organization delete flow.
export const deletedOrganizations = pgTable("deleted_organizations", {
  organizationId: text().primaryKey(),
  deletedAt: timestamp({ withTimezone: true }).notNull(),
  finalSeq: bigint({ mode: "number" }).notNull(),
  finalHash: bytea().notNull(),
});

// The last chain verification, run by the daily anchor job after it signs a
// manifest, so the audit log shows it without walking the chain again. The
// next run starts from checkedThroughDay's signed manifest. Not part of the
// chain; leaves with the organization.
export const auditVerifications = pgTable(
  "audit_verifications",
  {
    organizationId: text().primaryKey(),
    verifiedAt: timestamp({ withTimezone: true }).notNull(),
    ok: boolean().notNull(),
    checkedThroughSeq: bigint({ mode: "number" }).notNull(),
    anchorsChecked: integer().notNull(),
    // The last signed day the chain was checked against; null on rows
    // written before verification ran in the daily job.
    checkedThroughDay: text(),
    breakSeq: bigint({ mode: "number" }),
    breakReason: text(),
    breakDay: text(),
  },
  (t) => [
    foreignKey({
      columns: [t.organizationId],
      foreignColumns: [organization.id],
    }).onDelete("cascade"),
  ],
);
