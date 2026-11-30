// What live sync sends for each synced row (design doc 11), read from
// Postgres. Never secrets: a case row as the case list shows it, with people
// and groups by id. The agent id travels with every row, because that is what
// visibility (access.ts) is decided by.

import type { Tx } from "@preprocess/db/client";
import { agents } from "@preprocess/db/schema/access";
import { caseAssignees, cases } from "@preprocess/db/schema/cases";
import { deployments } from "@preprocess/db/schema/deployments";
import { syncChanges, syncHeads } from "@preprocess/db/schema/sync";
import type { SyncCase } from "@preprocess/sync/protocol";
import { and, asc, eq, gt, inArray } from "drizzle-orm";

export type ProjectedCase = { version: number; data: SyncCase };

const select = (tx: Tx) =>
  tx
    .select({
      case: cases,
      agentSlug: agents.slug,
      environment: deployments.environment,
      branch: deployments.gitBranch,
      version: syncChanges.version,
    })
    .from(cases)
    .innerJoin(agents, eq(agents.id, cases.agentId))
    .innerJoin(deployments, eq(deployments.id, cases.deploymentId))
    .leftJoin(
      syncChanges,
      and(
        eq(syncChanges.organizationId, cases.organizationId),
        eq(syncChanges.entity, "case"),
        eq(syncChanges.entityId, cases.id),
      ),
    );

const project = async (
  tx: Tx,
  rows: Awaited<ReturnType<ReturnType<typeof select>["where"]>>,
): Promise<ProjectedCase[]> => {
  const ids = rows.map((r) => r.case.id);
  const assigned = ids.length
    ? await tx
        .select({ caseId: caseAssignees.caseId, userId: caseAssignees.userId })
        .from(caseAssignees)
        .where(inArray(caseAssignees.caseId, ids))
        .orderBy(asc(caseAssignees.assignedAt), asc(caseAssignees.userId))
    : [];
  const byCase = new Map<string, string[]>();
  for (const a of assigned)
    byCase.set(a.caseId, [...(byCase.get(a.caseId) ?? []), a.userId]);
  return rows.map(({ case: k, ...r }) => ({
    version: r.version ?? 0,
    data: {
      id: k.id,
      agentId: k.agentId,
      agentSlug: r.agentSlug,
      environment: r.environment,
      branch: r.environment === "preview" ? r.branch : null,
      status: k.status,
      haltReason: k.haltReason,
      waitingOnGroupId: k.waitingOnGroupId,
      assigneeIds: byCase.get(k.id) ?? [],
      source: k.source,
      title: k.title,
      costMicroUsd: k.costMicroUsd,
      createdAt: k.createdAt.toISOString(),
      updatedAt: k.updatedAt.toISOString(),
      completedAt: k.completedAt?.toISOString() ?? null,
    },
  }));
};

/** The organization's newest change version and access version. */
export const syncHead = async (tx: Tx) => {
  const [head] = await tx
    .select({ version: syncHeads.version, access: syncHeads.accessVersion })
    .from(syncHeads);
  return head ?? { version: 0, access: 0 };
};

/**
 * Cases changed after `cursor`, oldest first, at most `limit` of them. A
 * case id with no row is a delete.
 */
export const changedCases = async (tx: Tx, cursor: number, limit: number) => {
  const changes = await tx
    .select({ id: syncChanges.entityId, version: syncChanges.version })
    .from(syncChanges)
    .where(and(eq(syncChanges.entity, "case"), gt(syncChanges.version, cursor)))
    .orderBy(asc(syncChanges.version))
    .limit(limit);
  const ids = changes.map((c) => c.id);
  const found = ids.length
    ? await project(tx, await select(tx).where(inArray(cases.id, ids)))
    : [];
  const data = new Map(found.map((r) => [r.data.id, r.data]));
  return changes.map((c) => ({
    id: c.id,
    version: c.version,
    data: data.get(c.id) ?? null,
  }));
};

/** Every case, by id after `after`: the projection's backfill. */
export const casesAfter = async (tx: Tx, after: string, limit: number) =>
  project(
    tx,
    await select(tx)
      .where(gt(cases.id, after))
      .orderBy(asc(cases.id))
      .limit(limit),
  );
