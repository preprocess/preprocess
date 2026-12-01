import { createFileRoute } from "@tanstack/react-router";

import { CaseInbox } from "../../features/agent-cases/case-inbox";
import {
  casesSearchForUrl,
  parseCasesSearch,
  patchCasesSearch,
  type CasesSearchParams,
} from "../../features/agent-cases/case-inbox-search";
import { loadCasesPage } from "../../features/agent-cases/list-org-cases";
import { useSettled } from "../../lib/use-settled";

export const Route = createFileRoute("/cases/")({
  // Live, the cases are synced rows; the case access and directory the
  // loader adds reload when grants, groups or the agents change.
  staticData: {
    ownsHeader: true,
    notices: () => ["directory", "settings:groups", "agents"],
  },
  validateSearch: (search: Record<string, unknown>): CasesSearchParams =>
    casesSearchForUrl(parseCasesSearch(search)),
  loader: async () => {
    const { access, directory, seed, seeded } = await loadCasesPage();
    return { access, directory, seed, seeded };
  },
  component: CasesIndexPage,
});

function CasesIndexPage() {
  const { access, directory, seed, seeded } = Route.useLoaderData();
  const search = parseCasesSearch(Route.useSearch());
  const navigate = Route.useNavigate();
  const startAgents = useSettled(access)?.startAgents ?? [];

  return (
    <CaseInbox
      onSearchChange={(patch, meta) => {
        void navigate({
          search: casesSearchForUrl(patchCasesSearch(search, patch)),
          replace: meta?.replace ?? true,
        });
      }}
      directory={directory}
      seed={seed}
      seeded={seeded}
      search={search}
      startAgents={startAgents}
    />
  );
}
