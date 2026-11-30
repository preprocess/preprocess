// What live sync sends for each synced row (design doc 11), read from
// Postgres. Never secrets: a case row as the case list shows it, with people
// and groups by id, and an agent as the agents list and its page header show
// it. The agent id travels with every row, because that is what visibility
// (access.ts) is decided by. Inbox items are per person and derived; the
// sync object works them out with apps/api/src/inbox.ts.

import type { Tx } from "@preprocess/db/client";
import { agents } from "@preprocess/db/schema/access";
import { caseAssignees, cases } from "@preprocess/db/schema/cases";
import { deployments } from "@preprocess/db/schema/deployments";
import { syncChanges, syncHeads } from "@preprocess/db/schema/sync";
import type {
  SyncAgent,
  SyncCase,
  SyncEntity,
} from "@preprocess/sync/protocol";
import { and, asc, desc, eq, gt, inArray, isNotNull, sql } from "drizzle-orm";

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

export type ProjectedAgent = { version: number; data: SyncAgent };

// Agents with their production deployment: the one promoted most recently.
const projectAgents = async (
  tx: Tx,
  rows: { agent: typeof agents.$inferSelect; version: number | null }[],
): Promise<ProjectedAgent[]> => {
  const ids = rows.map((r) => r.agent.id);
  const production = ids.length
    ? await tx
        .selectDistinctOn([deployments.agentId], {
          agentId: deployments.agentId,
          id: deployments.id,
          status: deployments.status,
          model: sql<string | null>`${deployments.manifest}->>'model'`,
          reasoning: sql<string | null>`${deployments.manifest}->>'reasoning'`,
          branch: deployments.gitBranch,
          commit: deployments.gitCommit,
          source: deployments.source,
          createdAt: deployments.createdAt,
        })
        .from(deployments)
        .where(
          and(
            inArray(deployments.agentId, ids),
            isNotNull(deployments.promotedAt),
          ),
        )
        .orderBy(deployments.agentId, desc(deployments.promotedAt))
    : [];
  const byAgent = new Map(production.map((d) => [d.agentId, d]));
  return rows.map(({ agent, version }) => {
    const d = byAgent.get(agent.id);
    return {
      version: version ?? 0,
      data: {
        id: agent.id,
        slug: agent.slug,
        productionBranch: agent.productionBranch,
        archived: agent.archivedAt !== null,
        production: d
          ? {
              id: d.id,
              status: d.status,
              model: d.model ?? "",
              reasoning: d.reasoning ?? "",
              branch: d.branch,
              commit: d.commit,
              source: d.source,
              createdAt: d.createdAt.toISOString(),
            }
          : null,
      },
    };
  });
};

const selectAgents = (tx: Tx) =>
  tx
    .select({ agent: agents, version: syncChanges.version })
    .from(agents)
    .leftJoin(
      syncChanges,
      and(
        eq(syncChanges.organizationId, agents.organizationId),
        eq(syncChanges.entity, "agent"),
        eq(syncChanges.entityId, agents.id),
      ),
    );

/** Every agent: the projection's backfill. Agents are few. */
export const allAgents = async (tx: Tx) =>
  projectAgents(tx, await selectAgents(tx).orderBy(asc(agents.id)));

export type Change =
  | {
      entity: "case";
      id: string;
      version: number;
      data: SyncCase | null;
    }
  | {
      entity: "agent";
      id: string;
      version: number;
      data: SyncAgent | null;
    }
  /**
   * Whose inbox may have changed: "read:<userId>" is one person's,
   * anything else anyone's (migration 0060).
   */
  | { entity: "inbox"; id: string; version: number; data: null };

/**
 * Changes after `cursor`, oldest first, from at most `limit` versions, and
 * the newest version read (null: none). A case or agent id with no row is a
 * delete.
 */
export const changedRows = async (
  tx: Tx,
  cursor: number,
  limit: number,
): Promise<{ changes: Change[]; last: number | null; more: boolean }> => {
  const changes = await tx
    .select({
      entity: syncChanges.entity,
      id: syncChanges.entityId,
      version: syncChanges.version,
    })
    .from(syncChanges)
    .where(gt(syncChanges.version, cursor))
    .orderBy(asc(syncChanges.version))
    .limit(limit);
  const ids = (entity: SyncEntity) =>
    changes.filter((c) => c.entity === entity).map((c) => c.id);
  const caseIds = ids("case");
  const agentIds = ids("agent");
  const [foundCases, foundAgents] = await Promise.all([
    caseIds.length
      ? project(tx, await select(tx).where(inArray(cases.id, caseIds)))
      : [],
    agentIds.length
      ? projectAgents(
          tx,
          await selectAgents(tx).where(inArray(agents.id, agentIds)),
        )
      : [],
  ]);
  const caseData = new Map(foundCases.map((r) => [r.data.id, r.data]));
  const agentData = new Map(foundAgents.map((r) => [r.data.id, r.data]));
  return {
    changes: changes.flatMap((c): Change[] => {
      switch (c.entity) {
        case "case":
          return [{ ...c, entity: "case", data: caseData.get(c.id) ?? null }];
        case "agent":
          return [{ ...c, entity: "agent", data: agentData.get(c.id) ?? null }];
        case "inbox":
          return [{ ...c, entity: "inbox", data: null }];
        default:
          return [];
      }
    }),
    last: changes.at(-1)?.version ?? null,
    more: changes.length === limit,
  };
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
