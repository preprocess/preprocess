import { createFileRoute } from "@tanstack/react-router";

import { CaseInbox } from "../../features/agent-cases/case-inbox";
import {
  casesSearchForUrl,
  parseCasesSearch,
  patchCasesSearch,
  type CasesSearchParams,
} from "../../features/agent-cases/case-inbox-search";
import { casesPageNotices } from "../../features/agent-cases/case-list-notices";
import { loadCasesPage } from "../../features/agent-cases/list-org-cases";
import { useStartAgents } from "../../features/agents/live-agents";

export const Route = createFileRoute("/cases/")({
  // Live, the cases are synced rows; the case access and directory the
  // loader adds reload when grants, groups or the agents change, or with
  // the page folds on, when grants or groups do (casesPageNotices).
  staticData: {
    ownsHeader: true,
    notices: ({ loaderData }) => casesPageNotices(loaderData),
  },
  validateSearch: (search: Record<string, unknown>): CasesSearchParams =>
    casesSearchForUrl(parseCasesSearch(search)),
  loader: () => loadCasesPage(),
  component: CasesIndexPage,
});

function CasesIndexPage() {
  const page = Route.useLoaderData();
  const search = parseCasesSearch(Route.useSearch());
  const navigate = Route.useNavigate();
  const startAgents = useStartAgents(page, page.seed);

  return (
    <CaseInbox
      onSearchChange={(patch, meta) => {
        void navigate({
          search: casesSearchForUrl(patchCasesSearch(search, patch)),
          replace: meta?.replace ?? true,
        });
      }}
      directory={page.directory}
      seed={page.seed}
      seeded={page.seeded}
      search={search}
      startAgents={startAgents}
    />
  );
}
