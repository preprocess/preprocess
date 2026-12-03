import { useEffect } from "react";
import { createFileRoute, notFound } from "@tanstack/react-router";
import { AgentNotFound } from "../../../../components/route-states";
import { CaseInbox } from "../../../../features/agent-cases/case-inbox";
import {
  casesSearchForUrl,
  parseCasesSearch,
  patchCasesSearch,
  type CasesSearchParams,
} from "../../../../features/agent-cases/case-inbox-search";
import { casesPageNotices } from "../../../../features/agent-cases/case-list-notices";
import { loadCasesPage } from "../../../../features/agent-cases/list-org-cases";
import { useStartAgents } from "../../../../features/agents/live-agents";

// Not nested under /agents/$agentId: seeded cases name agents the API
// doesn't have, so this page loads its agent through loadCasesPage.
export const Route = createFileRoute("/agents/$agentId_/cases/")({
  // Live, the cases are synced rows; the case access and directory the
  // loader adds reload when grants, groups or the agents change, or with
  // the page folds on, when grants or groups do (casesPageNotices).
  staticData: {
    ownsHeader: true,
    notices: ({ loaderData }) => casesPageNotices(loaderData),
  },
  validateSearch: (search: Record<string, unknown>): CasesSearchParams =>
    casesSearchForUrl(parseCasesSearch(search)),
  loader: async ({ params }) => {
    const { agent, ...page } = await loadCasesPage(params.agentId);
    if (!agent) throw notFound();
    return { ...page, agent };
  },
  component: AgentCasesPage,
  notFoundComponent: AgentNotFound,
});

function AgentCasesPage() {
  useEffect(() => {
    let idle = 0;
    const preload = () => {
      idle = window.requestIdleCallback(() => {
        void import("./$caseId");
        void import("../../../../features/agent-cases/case-input-workspace");
        void import("../../../../components/agent-elements/markdown");
        void import("@preprocess/ui/components/combobox");
        void import("../../../../lib/case-room-fast").then(({ caseRoomFast }) =>
          caseRoomFast(),
        );
      });
    };
    if (document.readyState === "complete") preload();
    else window.addEventListener("load", preload);
    return () => {
      window.removeEventListener("load", preload);
      window.cancelIdleCallback(idle);
    };
  }, []);
  const page = Route.useLoaderData();
  const { agent } = page;
  const search = parseCasesSearch(Route.useSearch());
  const navigate = Route.useNavigate();
  const startAgents = useStartAgents(page, page.seed);

  return (
    <CaseInbox
      agent={agent}
      onSearchChange={(patch, meta) => {
        void navigate({
          search: casesSearchForUrl(patchCasesSearch(search, patch)),
          replace: meta?.replace ?? true,
        });
      }}
      directory={page.directory}
      seed={page.seed}
      seeded={page.seeded}
      search={{ ...search, agent: [agent.id] }}
      startAgents={startAgents}
    />
  );
}
