import { createFileRoute, notFound } from "@tanstack/react-router";

import { AgentNotFound } from "../../../../components/route-states";
import { CaseInbox } from "../../../../features/agent-cases/case-inbox";
import {
  casesSearchForUrl,
  parseCasesSearch,
  patchCasesSearch,
  type CasesSearchParams,
} from "../../../../features/agent-cases/case-inbox-search";
import { loadCasesPage } from "../../../../features/agent-cases/list-org-cases";
import { useSettled } from "../../../../lib/use-settled";

// Not nested under /agents/$agentId: seeded cases name agents the API
// doesn't have, so this page loads its agent through loadCasesPage.
export const Route = createFileRoute("/agents/$agentId_/cases/")({
  // Live, the cases are synced rows; the case access and directory the
  // loader adds reload when grants, groups or the agents change.
  staticData: {
    ownsHeader: true,
    notices: () => ["directory", "settings:groups", "agents"],
  },
  validateSearch: (search: Record<string, unknown>): CasesSearchParams =>
    casesSearchForUrl(parseCasesSearch(search)),
  loader: async ({ params }) => {
    const { agent, access, directory, seed, seeded } = await loadCasesPage(
      params.agentId,
    );
    if (!agent) throw notFound();
    return { agent, access, directory, seed, seeded };
  },
  component: AgentCasesPage,
  notFoundComponent: AgentNotFound,
});

function AgentCasesPage() {
  const { agent, access, directory, seed, seeded } = Route.useLoaderData();
  const search = parseCasesSearch(Route.useSearch());
  const navigate = Route.useNavigate();
  const startAgents = useSettled(access)?.startAgents ?? [];

  return (
    <CaseInbox
      agent={agent}
      onSearchChange={(patch, meta) => {
        void navigate({
          search: casesSearchForUrl(patchCasesSearch(search, patch)),
          replace: meta?.replace ?? true,
        });
      }}
      directory={directory}
      seed={seed}
      seeded={seeded}
      search={{ ...search, agent: [agent.id] }}
      startAgents={startAgents}
    />
  );
}
