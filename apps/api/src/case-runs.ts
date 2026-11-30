// The runs index (PRE-186): one row per run of a case, kept by the case
// index's writer from the runtime's status events. A running status opens the
// case's next run; every other status settles the latest one, which a person
// may still move on (a waiting run completed or cancelled by hand).

import type { Tx } from "@preprocess/db/client";
import { newId } from "@preprocess/db/ids";
import { caseRuns } from "@preprocess/db/schema/cases";
import { desc, eq, sql } from "drizzle-orm";

import { traceIdOf } from "./otel.ts";

type Status = (typeof caseRuns.$inferSelect)["status"];

export const recordRun = async (
  tx: Tx,
  event: {
    organizationId: string;
    agentId: string;
    caseId: string;
    status: Status;
    costMicroUsd?: number | undefined;
  },
  before: { deploymentId: string; costMicroUsd: number },
  now: Date,
) => {
  const [latest] = await tx
    .select({
      id: caseRuns.id,
      number: caseRuns.number,
      status: caseRuns.status,
      endedAt: caseRuns.endedAt,
      caseCostBefore: caseRuns.caseCostBefore,
    })
    .from(caseRuns)
    .where(eq(caseRuns.caseId, event.caseId))
    .orderBy(desc(caseRuns.number))
    .limit(1);
  if (event.status === "running") {
    if (latest?.status === "running") return;
    await tx.insert(caseRuns).values({
      id: newId("run"),
      organizationId: event.organizationId,
      caseId: event.caseId,
      agentId: event.agentId,
      deploymentId: before.deploymentId,
      number: (latest?.number ?? 0) + 1,
      traceId: await traceIdOf(event.caseId),
      status: "running",
      startedAt: now,
      caseCostBefore: before.costMicroUsd,
    });
    return;
  }
  if (!latest) return;
  await tx
    .update(caseRuns)
    .set({
      status: event.status,
      endedAt: latest.endedAt ?? now,
      ...(event.costMicroUsd !== undefined && {
        costMicroUsd: Math.max(0, event.costMicroUsd - latest.caseCostBefore),
      }),
    })
    .where(eq(caseRuns.id, latest.id));
};

// A person cancelling a case ends its latest run, unless that run already
// completed or failed.
export const cancelRun = async (tx: Tx, caseId: string, now: Date) => {
  const [latest] = await tx
    .select({ id: caseRuns.id, status: caseRuns.status })
    .from(caseRuns)
    .where(eq(caseRuns.caseId, caseId))
    .orderBy(desc(caseRuns.number))
    .limit(1);
  if (!latest || latest.status === "completed" || latest.status === "failed")
    return;
  await tx
    .update(caseRuns)
    .set({
      status: "cancelled",
      endedAt: sql`coalesce(${caseRuns.endedAt}, ${now})`,
    })
    .where(eq(caseRuns.id, latest.id));
};
