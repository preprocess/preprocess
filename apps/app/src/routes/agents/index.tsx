import type { ServerMessage } from "@preprocess/sync/protocol";
import { createFileRoute } from "@tanstack/react-router";
import { useMemo } from "react";

import { AgentList } from "../../features/agents/agent-list";
import {
  agentSearchForUrl,
  parseAgentSearch,
  type AgentListSearchParams,
} from "../../features/agents/agent-list-search";
import type { OrgAgent } from "../../features/agents/list-org-agents";
import { useOrgAgents } from "../../features/agents/live-agents";
import {
  startableAgents,
  type CaseRights,
} from "../../features/agent-cases/case-api";
import { AddCaseButton } from "../../features/agent-cases/case-start-dialog";
import { loadAgentsPage } from "../../features/agent-cases/list-org-cases";

export const Route = createFileRoute("/agents/")({
  // Live, the agents are synced rows: revisiting reuses the loader's case
  // rights, which reload when grants change.
  staticData: {
    ownsHeader: true,
    notices: () => ["directory", "settings:groups"],
  },
  staleTime: Number.POSITIVE_INFINITY,
  validateSearch: (search: Record<string, unknown>): AgentListSearchParams =>
    agentSearchForUrl(parseAgentSearch(search)),
  loader: () => loadAgentsPage(),
  component: AgentsPage,
});

function AgentsPage() {
  const page = Route.useLoaderData();
  return page.seeded ? (
    <AgentsView agents={page.seeded} rights={page.rights} />
  ) : (
    <LiveAgentsView seed={page.seed} rights={page.rights} />
  );
}

function LiveAgentsView({
  seed,
  rights,
}: Readonly<{ seed: readonly ServerMessage[] | null; rights: CaseRights }>) {
  return <AgentsView agents={useOrgAgents(seed)} rights={rights} />;
}

function AgentsView({
  agents,
  rights,
}: Readonly<{ agents: readonly OrgAgent[]; rights: CaseRights }>) {
  const search = parseAgentSearch(Route.useSearch());
  const navigate = Route.useNavigate();
  const startAgents = useMemo(
    () =>
      startableAgents(
        rights,
        agents.map((agent) => agent.id),
      ),
    [rights, agents],
  );

  return (
    <AgentList
      actions={<AddCaseButton agents={startAgents} />}
      agents={agents}
      onSearchChange={(patch) => {
        void navigate({
          search: agentSearchForUrl({ ...search, ...patch }),
          replace: true,
        });
      }}
      search={search}
    />
  );
}
