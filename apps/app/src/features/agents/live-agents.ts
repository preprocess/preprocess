// The organization's agents, live (docs/design/11-live-sync.md): the agents
// the person may see (access.ts), held in the tab and kept current by live
// sync. The agents list and the agent page's header read from here.

import type { ServerMessage, SyncAgent } from "@preprocess/sync/protocol";
import { useMemo } from "react";

import { useSyncedRows } from "../../lib/sync/synced-rows";
import { seedRows, useSyncConnection } from "../../lib/sync/connection";
import { useIdleSyncConnection } from "../../lib/sync/notice";
import { useOrganizationId } from "../auth/auth-context";
import { startableAgents, type CaseRights } from "../agent-cases/case-api";
import type { OrgAgentDetail } from "./list-org-agents";

/** An agent row as the app's agent: addressed by slug. */
export const toOrgAgent = (row: SyncAgent): OrgAgentDetail => ({
  id: row.slug,
  agentId: row.id,
  name: row.slug,
  productionBranch: row.productionBranch,
  productionDeploymentId: row.production?.id ?? null,
  production: row.production && {
    id: row.production.id,
    status: row.production.status,
    model: row.production.model,
    reasoning: row.production.reasoning,
    branch: row.production.branch,
    commit: row.production.commit,
    source: row.production.source,
    createdAt: row.production.createdAt,
  },
});

/**
 * The agents that aren't archived, by name. `seed` is the route's first
 * sync frames, so the page renders with its rows.
 */
export function useOrgAgents(
  seed: readonly ServerMessage[] | null,
): readonly OrgAgentDetail[] {
  const organizationId = useOrganizationId();
  const connection = useSyncConnection(organizationId, seed);
  const agentSeed = useMemo(() => seedRows(seed, "agent"), [seed]);
  const rows = useSyncedRows(connection?.agents ?? null, agentSeed);
  return useMemo(
    () =>
      rows
        .filter((row) => !row.archived)
        .map(toOrgAgent)
        .sort((a, b) => a.name.localeCompare(b.name)),
    [rows],
  );
}

/**
 * The agents, by slug, whose cases the person may start: `rights` met with
 * the synced agents that aren't archived, so a deploy or an agent setting
 * reloads nothing. `seeded` dev states meet their seeded agents instead and
 * open no connection.
 */
export function useStartAgents(
  rights: CaseRights,
  seed: readonly ServerMessage[] | null,
  seeded: readonly string[] | null,
): readonly string[] {
  const organizationId = useOrganizationId();
  const connection = useSyncConnection(seeded ? null : organizationId, seed);
  const agentSeed = useMemo(() => seedRows(seed, "agent"), [seed]);
  const rows = useSyncedRows(connection?.agents ?? null, agentSeed);
  return useMemo(
    () =>
      startableAgents(
        rights,
        seeded ??
          rows
            .filter((row) => !row.archived)
            .map((row) => row.slug)
            .sort(),
      ),
    [rights, seeded, rows],
  );
}

/** The agent as its synced row has it now, else as the page loaded it. */
export function useLiveAgent(agent: OrgAgentDetail): OrgAgentDetail {
  const connection = useIdleSyncConnection(useOrganizationId());
  const rows = useSyncedRows(connection?.agents ?? null);
  const row = rows.find((a) => a.id === agent.agentId);
  return useMemo(() => (row ? toOrgAgent(row) : agent), [row, agent]);
}
