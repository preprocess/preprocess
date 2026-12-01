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

// Not nested under /agents/$agentId: seeded cases name agents the API
// doesn't have, so this page loads its agent through loadCasesPage.
export const Route = createFileRoute("/agents/$agentId_/cases/")({
  // Live, the cases and agents are synced rows; the case rights and
  // directory the loader adds reload when grants or groups change.
  staticData: {
    ownsHeader: true,
    notices: () => ["directory", "settings:groups"],
  },
  validateSearch: (search: Record<string, unknown>): CasesSearchParams =>
    casesSearchForUrl(parseCasesSearch(search)),
  loader: async ({ params }) => {
    const { agent, rights, directory, seed, seeded } = await loadCasesPage(
      params.agentId,
    );
    if (!agent) throw notFound();
    return { agent, rights, directory, seed, seeded };
  },
  component: AgentCasesPage,
  notFoundComponent: AgentNotFound,
});

function AgentCasesPage() {
  const { agent, rights, directory, seed, seeded } = Route.useLoaderData();
  const search = parseCasesSearch(Route.useSearch());
  const navigate = Route.useNavigate();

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
      rights={rights}
    />
  );
}
