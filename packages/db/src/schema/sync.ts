// The sync change log (design doc 11). Commit-time triggers (migration
// 0058) stamp every change to a synced row with the next version of its
// organization, so versions are gap-free and in commit order. The sync
// Durable Object reads changes after its cursor from here; Postgres stays the
// source of truth.

import {
  bigint,
  foreignKey,
  index,
  pgTable,
  primaryKey,
  text,
} from "drizzle-orm/pg-core";

import { organization } from "./auth.ts";

// One row per organization: the newest change version, and a counter that
// moves whenever who may see what may have changed (roles, groups, grants).
export const syncHeads = pgTable(
  "sync_heads",
  {
    organizationId: text().primaryKey(),
    version: bigint({ mode: "number" }).notNull().default(0),
    accessVersion: bigint({ mode: "number" }).notNull().default(0),
  },
  (t) => [
    foreignKey({
      columns: [t.organizationId],
      foreignColumns: [organization.id],
    }).onDelete("cascade"),
  ],
);

// The latest change per synced row, compacted by construction: a later change
// to the same row replaces its version. A row missing from its own table is a
// delete.
export const syncChanges = pgTable(
  "sync_changes",
  {
    organizationId: text().notNull(),
    entity: text().notNull(),
    entityId: text().notNull(),
    version: bigint({ mode: "number" }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.organizationId, t.entity, t.entityId] }),
    index().on(t.organizationId, t.version),
    foreignKey({
      columns: [t.organizationId],
      foreignColumns: [organization.id],
    }).onDelete("cascade"),
  ],
);
