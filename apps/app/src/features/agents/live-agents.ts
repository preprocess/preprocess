// The organization's agents, live (docs/design/11-live-sync.md): the agents
// the person may see (access.ts), held in the tab and kept current by live
// sync. The agent page's header reads from here.

import type { SyncAgent } from "@preprocess/sync/protocol";
import { useMemo } from "react";

import { useSyncedRows } from "../../lib/sync/collection";
import { useIdleSyncConnection } from "../../lib/sync/notice";
import { useOrganizationId } from "../auth/auth-context";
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

/** The agent as its synced row has it now, else as the page loaded it. */
export function useLiveAgent(agent: OrgAgentDetail): OrgAgentDetail {
  const connection = useIdleSyncConnection(useOrganizationId());
  const rows = useSyncedRows(connection?.agents ?? null);
  const row = rows.find((a) => a.id === agent.agentId);
  return useMemo(() => (row ? toOrgAgent(row) : agent), [row, agent]);
}
