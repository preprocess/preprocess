import type { ServerMessage } from "@preprocess/sync/protocol";
import { createFileRoute } from "@tanstack/react-router";

import { AgentList } from "../../features/agents/agent-list";
import {
  agentSearchForUrl,
  parseAgentSearch,
  type AgentListSearchParams,
} from "../../features/agents/agent-list-search";
import type { OrgAgent } from "../../features/agents/list-org-agents";
import { useOrgAgents } from "../../features/agents/live-agents";
import { AddCaseButton } from "../../features/agent-cases/case-start-dialog";
import { loadAgentsPage } from "../../features/agent-cases/list-org-cases";

export const Route = createFileRoute("/agents/")({
  // Live, the agents are synced rows: revisiting reuses the loader's case
  // access, which reloads when grants change.
  staticData: { ownsHeader: true, notices: () => ["directory"] },
  staleTime: Number.POSITIVE_INFINITY,
  validateSearch: (search: Record<string, unknown>): AgentListSearchParams =>
    agentSearchForUrl(parseAgentSearch(search)),
  loader: () => loadAgentsPage(),
  component: AgentsPage,
});

function AgentsPage() {
  const page = Route.useLoaderData();
  return page.seeded ? (
    <AgentsView agents={page.seeded} startAgents={page.access.startAgents} />
  ) : (
    <LiveAgentsView seed={page.seed} startAgents={page.access.startAgents} />
  );
}

function LiveAgentsView({
  seed,
  startAgents,
}: Readonly<{
  seed: readonly ServerMessage[] | null;
  startAgents: readonly string[];
}>) {
  return <AgentsView agents={useOrgAgents(seed)} startAgents={startAgents} />;
}

function AgentsView({
  agents,
  startAgents,
}: Readonly<{ agents: readonly OrgAgent[]; startAgents: readonly string[] }>) {
  const search = parseAgentSearch(Route.useSearch());
  const navigate = Route.useNavigate();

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
