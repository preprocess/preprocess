import { Button } from "@preprocess/ui/components/button";
import { ScrollArea } from "@preprocess/ui/components/scroll-area";
import { fontWeights } from "@preprocess/ui/lib/font-weight";
import { Link, useParams } from "@tanstack/react-router";
import { useEffect, useState } from "react";

import { currentScenario } from "../../scenarios/current-scenario";
import { useOrganizationId } from "../auth/auth-context";
import { orgApi } from "../auth/client";
import { LogList, type Log } from "../logs/agent-logs";
import { useCaseRuns } from "../observability/observability-api";
import { BUILDER_ROLES } from "../settings/settings-nav";
import { useSettingsRole } from "../settings/use-role";

import type { CaseRoomState, RoomMessage } from "./case-room-state";
import { groupName } from "./case-room-review";
import { CaseWorkSkeleton } from "./case-room-skeleton";
import { useCaseWork, useCaseWorkPending } from "./case-work-context";

// UTC, so the server render and the browser agree.
const time = new Intl.DateTimeFormat("en", {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
  timeZone: "UTC",
  timeZoneName: "short",
});

const AUTHOR: Record<RoomMessage["kind"], string> = {
  input: "Input",
  agent: "Agent",
  person: "Person",
  tag: "Agent",
  event: "Preprocess",
};

function headline(message: RoomMessage) {
  if (message.kind === "tag" && message.group)
    return `Tagged ${groupName(message.group)}`;
  if (message.kind === "person")
    return message.by === "person:usr_you" ? "You" : "A person";
  return AUTHOR[message.kind];
}

type Logs =
  | { kind: "loading" }
  | { kind: "failed" }
  | { kind: "ready"; logs: readonly Log[] };

/**
 * The case's run logs from the API (design doc 09), newest first. Read again
 * whenever the room's work is, keeping the shown logs meanwhile.
 */
function CaseRunLogs({
  agentId,
  caseId,
  room,
}: Readonly<{ agentId: string; caseId: string; room: CaseRoomState }>) {
  const organizationId = useOrganizationId();
  const [state, setState] = useState<Logs>({ kind: "loading" });
  useEffect(() => {
    let current = true;
    orgApi<{ logs: Log[] }>(
      organizationId,
      `/cases/${encodeURIComponent(caseId)}/logs?limit=200`,
    )
      .then((page) => {
        if (current) setState({ kind: "ready", logs: page.logs });
      })
      .catch(() => {
        if (current) setState({ kind: "failed" });
      });
    return () => {
      current = false;
    };
  }, [organizationId, caseId, room]);
  return (
    <section className="flex flex-col gap-3">
      <span
        className="text-body text-foreground"
        style={{ fontVariationSettings: fontWeights.semibold }}
      >
        Logs
      </span>
      {state.kind === "loading" ? (
        <span className="text-body text-muted-foreground">Loading logs…</span>
      ) : state.kind === "failed" ? (
        <span className="text-body text-muted-foreground">
          Could not load this case's logs.
        </span>
      ) : state.logs.length === 0 ? (
        <span className="text-body text-muted-foreground">
          No logs for this case yet.
        </span>
      ) : (
        <LogList agentSlug={agentId} logs={state.logs} />
      )}
    </section>
  );
}

/** Each run's trace, for those who may open Observability. */
function OpenTraces({
  agentId,
  caseId,
}: Readonly<{ agentId: string; caseId: string }>) {
  const role = useSettingsRole();
  const runs = useCaseRuns(
    caseId,
    Boolean(role && BUILDER_ROLES.includes(role)),
  );
  const items = runs.data?.items ?? [];
  if (!items.length) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      {items.map((run) => (
        <span className="flex items-center gap-2" key={run.id}>
          {items.length > 1 ? (
            <span className="text-caption text-muted-foreground">
              Run {run.number}
            </span>
          ) : null}
          <Button asChild size="compact" variant="secondary">
            <Link
              params={{ agentId, runId: run.id }}
              to="/agents/$agentId/observability/$runId"
            >
              Open trace
            </Link>
          </Button>
        </span>
      ))}
    </div>
  );
}

/** The Run view: each run and what happened in it, oldest first, and the
 * case's run logs when the room reads the API. */
export function CaseRoomRun() {
  const work = useCaseWork();
  const pending = useCaseWorkPending();
  const { agentId, caseId } = useParams({ strict: false });
  const live = currentScenario()["case-work"] === "live";
  if (pending) return <CaseWorkSkeleton shape="thread" />;
  if (!work || (work.room.thread.length === 0 && !live)) return null;
  const { room } = work;
  return (
    <ScrollArea className="min-h-0 flex-1" viewportClassName="scroll-fade">
      <div className="mx-auto flex w-full max-w-2xl flex-col gap-3 px-5 py-5">
        {live && agentId && caseId ? (
          <OpenTraces agentId={agentId} caseId={caseId} />
        ) : null}
        <span className="text-body text-muted-foreground">
          {room.run === 1 ? "1 run" : `${room.run} runs`}
        </span>
        <ol className="flex flex-col border-l border-border">
          {room.thread.map((message) => (
            <li
              className="relative flex flex-col gap-0.5 py-2 pl-4 before:absolute before:top-3.5 before:-left-[3px] before:size-1.5 before:rounded-full before:bg-muted-foreground"
              key={message.id}
            >
              <span className="flex items-baseline gap-2">
                <span
                  className="text-body text-foreground"
                  style={{ fontVariationSettings: fontWeights.semibold }}
                >
                  {headline(message)}
                </span>
                <span className="text-body text-muted-foreground">
                  {time.format(new Date(message.at))}
                </span>
              </span>
              <span className="text-body text-muted-foreground">
                {message.text}
              </span>
            </li>
          ))}
        </ol>
        {live && agentId && caseId ? (
          <CaseRunLogs agentId={agentId} caseId={caseId} room={room} />
        ) : null}
      </div>
    </ScrollArea>
  );
}
