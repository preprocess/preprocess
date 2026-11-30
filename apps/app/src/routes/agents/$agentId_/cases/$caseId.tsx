import { createFileRoute, notFound, useRouter } from "@tanstack/react-router";
import { useMemo } from "react";

import {
  AgentNotFound,
  CaseLinkNotValid,
} from "../../../../components/route-states";
import {
  parseAgentCaseRef,
  stringifyAgentCaseRef,
} from "../../../../features/agent-cases/agent-case-ref";
import { AgentCaseRoom } from "../../../../features/agent-cases/agent-case-room";
import { rememberedCasesSearch } from "../../../../features/agent-cases/case-inbox-search";
import {
  attachCaseFiles,
  caseWorkActions,
  openCaseFile,
} from "../../../../features/agent-cases/case-room-data";
import { useAuth } from "../../../../features/auth/auth-context";
import { FLUE_LAB_INPUT_SAMPLES } from "../../../../features/agent-cases/flue-lab-input-samples";
import { currentScenario } from "../../../../scenarios/current-scenario";
import { useOrgCases } from "../../../../features/agent-cases/live-cases";
import {
  assigneeCandidates,
  caseNeighbors,
  loadCaseRoomPage,
  orgCaseStatusSetter,
  setCaseAssignees,
} from "../../../../features/agent-cases/list-org-cases";

/** `view=review` opens the room on its Review view. */
type CaseRoomSearch = { view?: "review" };

// Not nested under /agents/$agentId, like the agent's case list: seeded
// cases name agents the API doesn't have.
export const Route = createFileRoute("/agents/$agentId_/cases/$caseId")({
  staticData: { ownsHeader: true },
  params: {
    parse: (raw) => parseAgentCaseRef(raw),
    stringify: (ref) => stringifyAgentCaseRef(ref),
  },
  validateSearch: (search: Record<string, unknown>): CaseRoomSearch =>
    search.view === "review" ? { view: "review" } : {},
  loader: async ({ params }) => {
    const page = await loadCaseRoomPage(params.agentId, params.caseId);
    if (!page.agent) throw notFound();
    return { ...page, agent: page.agent };
  },
  component: AgentCasePage,
  errorComponent: CaseLinkNotValid,
  notFoundComponent: AgentNotFound,
});

function AgentCasePage() {
  const caseRef = Route.useParams();
  const { view } = Route.useSearch();
  const { agent, room, access, files, directory, seed, seeded } =
    Route.useLoaderData();
  const { cases } = useOrgCases(seeded, directory, seed);
  const router = useRouter();
  const { organizationId } = useAuth();
  const { agentId, caseId } = caseRef;
  const item = cases.find((candidate) => candidate.id === caseId) ?? null;
  // Prev/next step through the list as it was last shown.
  const neighbors = useMemo(
    () => caseNeighbors(cases, rememberedCasesSearch(), caseId),
    [cases, caseId],
  );
  const refresh = async <T,>(result: Promise<T>) => {
    const value = await result;
    await router.invalidate();
    return value;
  };
  const setStatus = orgCaseStatusSetter();
  const canWork = access.startAgents.includes(agentId);

  return (
    <AgentCaseRoom
      agent={agent}
      assign={
        access.canAssign && item
          ? {
              candidates: assigneeCandidates,
              save: (ids) => refresh(setCaseAssignees(item, ids)),
            }
          : undefined
      }
      caseFiles={{
        files,
        open: (file) => openCaseFile(organizationId, agentId, caseId, file),
        attach:
          canWork && room.status !== "cancelled"
            ? (picked) => refresh(attachCaseFiles(agentId, caseId, picked))
            : undefined,
      }}
      caseItem={item}
      caseRef={caseRef}
      initialView={view}
      // Seeded input so the viewers are exercisable, for seeded cases only.
      // Builds outside dev serve none.
      inputSamples={
        import.meta.env.DEV && currentScenario()["case-work"] !== "live"
          ? FLUE_LAB_INPUT_SAMPLES
          : undefined
      }
      neighbors={neighbors}
      work={{
        room,
        actions: caseWorkActions(agentId, caseId, refresh, canWork),
      }}
      onStatusChange={
        setStatus
          ? (status) => refresh(setStatus(agentId, caseId, status))
          : undefined
      }
    />
  );
}
