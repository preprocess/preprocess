import { createFileRoute, notFound, useRouter } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  AgentNotFound,
  CaseLinkNotValid,
} from "../../../../components/route-states";
import {
  parseAgentCaseRef,
  stringifyAgentCaseRef,
} from "../../../../features/agent-cases/agent-case-ref";
import { AgentCaseRoom } from "../../../../features/agent-cases/agent-case-room";
import type { CaseFile } from "../../../../features/agent-cases/case-api";
import type { CaseRoomState } from "../../../../features/agent-cases/case-room-state";
import { rememberedCasesSearch } from "../../../../features/agent-cases/case-inbox-search";
import {
  attachCaseFiles,
  caseWorkActions,
  getCaseWork,
  openCaseFile,
} from "../../../../features/agent-cases/case-room-data";
import {
  useAuth,
  useOrganizationId,
} from "../../../../features/auth/auth-context";
import { currentScenario } from "../../../../scenarios/current-scenario";
import { useOrgCases } from "../../../../features/agent-cases/live-cases";
import {
  assigneeCandidates,
  caseNeighbors,
  loadCaseRoomPage,
  orgCaseStatusSetter,
  setCaseAssignees,
} from "../../../../features/agent-cases/list-org-cases";
import { useSyncNotice } from "../../../../lib/sync/notice";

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
    // Seeded input so the viewers are exercisable, for seeded cases only.
    // Builds outside dev load none.
    const inputSamples =
      import.meta.env.DEV && currentScenario()["case-work"] !== "live"
        ? (
            await import("../../../../features/agent-cases/flue-lab-input-samples")
          ).FLUE_LAB_INPUT_SAMPLES
        : undefined;
    return { ...page, agent: page.agent, inputSamples };
  },
  component: AgentCasePage,
  errorComponent: CaseLinkNotValid,
  notFoundComponent: AgentNotFound,
});

function AgentCasePage() {
  const caseRef = Route.useParams();
  const { view } = Route.useSearch();
  const {
    agent: loadedAgent,
    agentPending: agentPendingLoad,
    agentRead,
    room: roomPromise,
    work: loadedWork,
    access: accessRead,
    files: filesRead,
    directory,
    seed,
    seeded,
    inputSamples,
  } = Route.useLoaderData();
  const { cases } = useOrgCases(seeded, directory, seed);
  const settledAgent = useSettled(agentRead);
  const agent = settledAgent ?? loadedAgent;
  const agentPending = Boolean(agentPendingLoad) && settledAgent === null;
  const access = useSettled(accessRead);
  const files = useSettled(filesRead) ?? [];
  const router = useRouter();
  const { organizationId } = useAuth();
  const { agentId, caseId } = caseRef;
  const work = useRoomWork(
    agent.agentId,
    agentId,
    caseId,
    roomPromise,
    files,
    loadedWork,
  );
  const { room } = work;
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
  // The room's own writes reread only its work: the `cases:<agent>` kind
  // their answers name starts the reread, which the action waits for.
  const refreshWork = async <T,>(result: Promise<T>) => {
    const value = await result;
    await work.settle();
    return value;
  };
  const setStatus = orgCaseStatusSetter();
  const canWork = access?.startAgents.includes(agentId) ?? false;

  return (
    <AgentCaseRoom
      agent={agent}
      agentPending={agentPending}
      assign={
        access?.canAssign && item
          ? {
              candidates: assigneeCandidates,
              save: (ids) => refresh(setCaseAssignees(item, ids)),
            }
          : undefined
      }
      caseFiles={{
        files: work.files,
        open: (file) => openCaseFile(organizationId, agentId, caseId, file),
        attach:
          canWork && room && room.status !== "cancelled"
            ? (picked) => refreshWork(attachCaseFiles(agentId, caseId, picked))
            : undefined,
      }}
      caseItem={item}
      caseRef={caseRef}
      initialView={view}
      inputSamples={inputSamples}
      neighbors={neighbors}
      work={
        room
          ? {
              room,
              actions: caseWorkActions(agentId, caseId, refreshWork, canWork),
            }
          : null
      }
      workPending={!room}
      onStatusChange={
        setStatus
          ? (status) => refresh(setStatus(agentId, caseId, status))
          : undefined
      }
    />
  );
}

/**
 * A loader value that may still be on its way (the case room shell). Null
 * until the promise it came from settles; a failed read stays null, so the
 * room keeps its controls off.
 */
function useSettled<T>(value: T | Promise<T>): T | null {
  const promise = value instanceof Promise ? value : null;
  const [settled, setSettled] = useState<{
    promise: Promise<T>;
    value: T;
  } | null>(null);
  useEffect(() => {
    if (!promise) return;
    let current = true;
    promise.then(
      (read) => {
        if (current) setSettled({ promise, value: read });
      },
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [promise]);
  if (!promise) return value as T;
  return settled?.promise === promise ? settled.value : null;
}

type Settled = { room?: CaseRoomState; error?: Error };

// Settled room reads by promise, so a room preloaded on hover shows at once
// instead of a frame of skeleton.
const settledReads = new WeakMap<Promise<CaseRoomState>, Settled>();

/**
 * The room's work once its promise settles. A reload after a write keeps the
 * work shown until the new one arrives; only another case starts empty. A
 * failed read throws to the route's error component, as the loader did.
 */
function useSettledRoom(
  caseId: string,
  promise: Promise<CaseRoomState>,
  loadedWork: CaseRoomState | null,
) {
  const [settled, setSettled] = useState<(Settled & { caseId: string }) | null>(
    loadedWork ? { caseId, room: loadedWork } : null,
  );
  useEffect(() => {
    let current = true;
    const keep = (read: Settled) => {
      settledReads.set(promise, read);
      if (current) setSettled({ caseId, ...read });
    };
    promise.then(
      (room) => keep({ room }),
      (error: unknown) =>
        keep({
          error: error instanceof Error ? error : new Error(String(error)),
        }),
    );
    return () => {
      current = false;
    };
  }, [caseId, promise]);
  const read =
    settledReads.get(promise) ??
    (loadedWork ? { room: loadedWork } : null) ??
    (settled?.caseId === caseId ? settled : null);
  if (!read) return null;
  if (read.error) throw read.error;
  return read.room ?? null;
}

type Reread = {
  agentId: string;
  caseId: string;
  promise: Promise<CaseRoomState>;
  room: CaseRoomState;
  files: CaseFile[];
};

/**
 * The room's work and files: the loader's first, then each reread, which a
 * `cases:<agent>` notice starts, from another tab or this one's own write.
 * Rereads run one at a time; one asked for while another runs starts after
 * it, so it sees every write before it. A failed reread keeps the shown work. A newer
 * loader read (another case, or a write elsewhere on the page) wins once it
 * settles.
 */
function useRoomWork(
  noticeAgent: string,
  agentId: string,
  caseId: string,
  promise: Promise<CaseRoomState>,
  files: CaseFile[],
  loadedWork: CaseRoomState | null,
) {
  const loaded = useSettledRoom(caseId, promise, loadedWork);
  const [reread, setReread] = useState<Reread | null>(null);
  const target = useRef({ agentId, caseId, promise });
  useEffect(() => {
    target.current = { agentId, caseId, promise };
  }, [agentId, caseId, promise]);
  const reads = useRef<{
    running: Promise<void> | null;
    queued: Promise<void> | null;
  }>({ running: null, queued: null });
  const reload = useCallback((): Promise<void> => {
    const queue = reads.current;
    if (queue.queued) return queue.queued;
    const start = () => {
      const read = target.current;
      const run: Promise<void> = getCaseWork(read.agentId, read.caseId)
        .then(
          (work) => setReread({ ...read, ...work }),
          () => undefined,
        )
        .finally(() => {
          if (queue.running === run) queue.running = null;
        });
      queue.running = run;
      return run;
    };
    if (!queue.running) return start();
    queue.queued = queue.running.then(() => {
      queue.queued = null;
      return start();
    });
    return queue.queued;
  }, []);
  useSyncNotice(useOrganizationId(), [`cases:${noticeAgent}`], () => {
    void reload();
  });
  // The reread a write's own notice started, or a new one when it named none
  // (a seeded write, or one that changed nothing).
  const settle = useCallback(
    () => reads.current.queued ?? reads.current.running ?? reload(),
    [reload],
  );
  const shown =
    reread?.caseId === caseId &&
    (reread.promise === promise || !settledReads.has(promise))
      ? reread
      : null;
  return {
    room: shown?.room ?? loaded,
    files: shown?.files ?? files,
    settle,
  };
}
