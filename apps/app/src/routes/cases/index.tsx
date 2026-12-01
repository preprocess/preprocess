import { createFileRoute } from "@tanstack/react-router";

import { CaseInbox } from "../../features/agent-cases/case-inbox";
import {
  casesSearchForUrl,
  parseCasesSearch,
  patchCasesSearch,
  type CasesSearchParams,
} from "../../features/agent-cases/case-inbox-search";
import { loadCasesPage } from "../../features/agent-cases/list-org-cases";

export const Route = createFileRoute("/cases/")({
  // Live, the cases and agents are synced rows; the case rights and
  // directory the loader adds reload when grants or groups change.
  staticData: {
    ownsHeader: true,
    notices: () => ["directory", "settings:groups"],
  },
  validateSearch: (search: Record<string, unknown>): CasesSearchParams =>
    casesSearchForUrl(parseCasesSearch(search)),
  loader: async () => {
    const { rights, directory, seed, seeded } = await loadCasesPage();
    return { rights, directory, seed, seeded };
  },
  component: CasesIndexPage,
});

function CasesIndexPage() {
  const { rights, directory, seed, seeded } = Route.useLoaderData();
  const search = parseCasesSearch(Route.useSearch());
  const navigate = Route.useNavigate();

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
      rights={rights}
    />
  );
}
