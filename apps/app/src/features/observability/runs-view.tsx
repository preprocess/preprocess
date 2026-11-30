"use client";

import { Badge } from "@preprocess/ui/components/badge";
import { Button } from "@preprocess/ui/components/button";
import { ScrollArea } from "@preprocess/ui/components/scroll-area";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
} from "@preprocess/ui/components/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@preprocess/ui/components/table";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";

import {
  CouldntLoadArt,
  NoResultsArt,
  RunTabArt,
} from "../../components/empty-art";
import { useOrganizationId } from "../auth/auth-context";
import { orgApi } from "../auth/client";
import {
  SettingsCard,
  SettingsEmpty,
  SettingsSearchField,
  SettingsSection,
  SettingsSkeletonRows,
  SkeletonLine,
} from "../settings/kit";
import { SettingsStacked } from "../settings/settings-widgets";
import {
  formatCost,
  formatCount,
  formatDuration,
  formatStarted,
  shortId,
  prefetchTrace,
  runMatches,
  type Health,
  type Run,
  type RunFilters,
  type RunStatus,
  STATUS_FILTERS,
  type StatusFilter,
  useRunHealth,
  useRuns,
  WHEN,
  type When,
} from "./observability-api";

const STATUS: Record<
  RunStatus,
  { color: "green" | "red" | "gray" | "amber"; label: string }
> = {
  running: { color: "gray", label: "Running" },
  waiting: { color: "amber", label: "Waiting on a person" },
  completed: { color: "green", label: "Completed" },
  failed: { color: "red", label: "Failed" },
  halted: { color: "amber", label: "Halted" },
  cancelled: { color: "amber", label: "Halted" },
};

export function RunStatusBadge({ status }: { status: RunStatus }) {
  return (
    <Badge color={STATUS[status].color} variant="dot">
      {STATUS[status].label}
    </Badge>
  );
}

/** A Select over fixed options, for the filter row. */
export function FilterSelect<T extends string>({
  label,
  value,
  options,
  onChange,
  className,
}: {
  label: string;
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
  className: string;
}) {
  return (
    <Select onValueChange={(next) => onChange(next as T)} value={value}>
      <SelectTrigger aria-label={label} className={className} />
      <SelectContent>
        {options.map((option, index) => (
          <SelectItem index={index} key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function Stats({ health, when }: { health: Health; when: When }) {
  const rate = health.runs ? (health.failed / health.runs) * 100 : 0;
  const cells: [string, string, string | null][] = [
    ["Runs", formatCount(health.runs), WHEN[when].label],
    ["Failed", formatCount(health.failed), rate.toFixed(1) + "%"],
    [
      "Median duration",
      health.medianMs === null ? "–" : formatDuration(health.medianMs),
      health.p95Ms === null ? null : "p95 " + formatDuration(health.p95Ms),
    ],
    ["Cost", formatCost(health.costMicroUsd), WHEN[when].label],
  ];
  return (
    <SettingsCard className="grid grid-cols-2 divide-border/60 md:grid-cols-4 md:divide-x">
      {cells.map(([label, value, detail]) => (
        <div className="flex flex-col gap-0.5 px-5 py-4" key={label}>
          <span className="text-caption text-muted-foreground">{label}</span>
          <span className="text-subtitle text-foreground tabular-nums">
            {value}
          </span>
          {detail ? (
            <span className="text-caption text-muted-foreground">{detail}</span>
          ) : null}
        </div>
      ))}
    </SettingsCard>
  );
}

function StatsSkeleton() {
  return (
    <SettingsCard className="grid grid-cols-2 md:grid-cols-4">
      {[0, 1, 2, 3].map((i) => (
        <div className="flex flex-col gap-2 px-5 py-4" key={i}>
          <SkeletonLine role="caption" width={64} />
          <SkeletonLine role="subtitle" width={96} />
        </div>
      ))}
    </SettingsCard>
  );
}

const STATUS_OPTIONS = (
  Object.entries(STATUS_FILTERS) as [StatusFilter, { label: string }][]
).map(([value, f]) => ({ value, label: f.label }));
const WHEN_OPTIONS = (Object.entries(WHEN) as [When, { label: string }][]).map(
  ([value, w]) => ({ value, label: w.label }),
);

const ALL = "all";

function useDebounced(value: string, ms: number) {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return debounced;
}

/**
 * Runs across the organization, or one agent's (`agent`, its slug): the
 * health strip over the When filter, the filters, and the runs newest first.
 * A row opens the run's trace.
 */
export function RunsView({ agent }: { agent?: string }) {
  const organizationId = useOrganizationId();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<StatusFilter>("any");
  const [when, setWhen] = useState<When>("day");
  const [picked, setPicked] = useState(ALL);
  // Rows held narrow at once; the API is asked once typing pauses.
  const search = useDebounced(query.trim(), 250);
  const scope = { agent };
  const filters: RunFilters = {
    agent: agent ?? (picked === ALL ? undefined : picked),
    deployment: agent && picked !== ALL ? picked : undefined,
    status,
    when,
    search,
  };
  const runs = useRuns(filters, scope);
  const health = useRunHealth({ agent, when });
  // Whether any run exists at all, asked only when this window has none.
  const windowEmpty = health.data?.runs === 0 && !health.isPlaceholderData;
  const ever = useQuery({
    queryKey: ["runs-ever", organizationId, agent ?? ""],
    enabled: windowEmpty,
    queryFn: () =>
      orgApi<{ items: Run[] }>(
        organizationId,
        "/runs?limit=1" + (agent ? "&agent=" + encodeURIComponent(agent) : ""),
      ),
  });
  const agents = useQuery({
    queryKey: ["agents", organizationId],
    meta: { notices: ["agents"] },
    enabled: !agent,
    queryFn: () =>
      orgApi<{ id: string; slug: string }[]>(organizationId, "/agents"),
  });
  const items = (runs.data?.pages.flatMap((p) => p.items) ?? []).filter((run) =>
    runMatches(run, { ...filters, search: query.trim() }),
  );
  const deployments = [
    ...new Set(
      (
        queryClient
          .getQueryData<{ pages: { items: Run[] }[] }>([
            "runs",
            organizationId,
            agent ?? "",
            "",
            "any",
            when,
            "",
          ])
          ?.pages.flatMap((p) => p.items) ?? items
      ).map((r) => r.deploymentId),
    ),
  ];
  const filtered = status !== "any" || query.trim() !== "" || picked !== ALL;
  const clear = () => {
    setQuery("");
    setStatus("any");
    setPicked(ALL);
  };
  const empty = windowEmpty && !filtered && ever.data?.items.length === 0;
  const loading = runs.isPending || health.isPending;
  const failed = runs.isError || health.isError;

  const open = (run: Run) =>
    void navigate({
      to: "/settings/organization/observability/$runId",
      params: { runId: run.id },
      search: agent ? { agent } : {},
    });

  return (
    <SettingsStacked>
      {failed || empty ? null : loading || !health.data ? (
        <StatsSkeleton />
      ) : (
        <Stats health={health.data} when={when} />
      )}
      <SettingsSection className="[contain:inline-size]">
        <div className="flex flex-col gap-3 md:flex-row md:items-center">
          <SettingsSearchField
            className="md:min-w-48 md:flex-1"
            label="Search runs"
            onChange={setQuery}
            placeholder="Search cases, run and trace IDs"
            value={query}
          />
          <div className="flex flex-wrap gap-2">
            {agent ? (
              <FilterSelect
                className="max-sm:min-w-0 sm:w-40"
                label="Deployment"
                onChange={setPicked}
                options={[
                  { value: ALL, label: "All deployments" },
                  ...deployments.map((d) => ({ value: d, label: d })),
                ]}
                value={picked}
              />
            ) : (
              <FilterSelect
                className="max-sm:min-w-0 sm:w-40"
                label="Agent"
                onChange={setPicked}
                options={[
                  { value: ALL, label: "All agents" },
                  ...(agents.data ?? []).map((a) => ({
                    value: a.slug,
                    label: a.slug,
                  })),
                ]}
                value={picked}
              />
            )}
            <FilterSelect
              className="max-sm:min-w-0 sm:w-40"
              label="Status"
              onChange={setStatus}
              options={STATUS_OPTIONS}
              value={status}
            />
            <FilterSelect
              className="max-sm:min-w-0 sm:w-36"
              label="When"
              onChange={setWhen}
              options={WHEN_OPTIONS}
              value={when}
            />
          </div>
        </div>
        {failed ? (
          <SettingsEmpty
            action={
              <Button
                onClick={() => {
                  void runs.refetch();
                  void health.refetch();
                }}
                size="sm"
                variant="secondary"
              >
                Try again
              </Button>
            }
            art={<CouldntLoadArt />}
            description="Something went wrong. Try again."
            title="Couldn't load runs"
          />
        ) : loading ? (
          <SettingsCard>
            <SettingsSkeletonRows count={8} />
          </SettingsCard>
        ) : empty ? (
          <SettingsEmpty
            art={<RunTabArt />}
            description="Agents haven't worked a case yet."
            title="No runs yet"
          />
        ) : items.length === 0 ? (
          <SettingsEmpty
            action={
              <Button onClick={clear} size="sm" variant="secondary">
                Clear filters
              </Button>
            }
            art={<NoResultsArt />}
            description="Try other filters."
            title="No matching runs"
          />
        ) : (
          <>
            <SettingsCard className="sm:hidden">
              <ul className="divide-y divide-border [contain:inline-size]">
                {items.map((run) => (
                  <li
                    className="flex cursor-pointer flex-col gap-0.5 px-5 py-3"
                    key={run.id}
                    onClick={() => open(run)}
                    onFocus={() =>
                      prefetchTrace(queryClient, organizationId, run.id)
                    }
                    onKeyDown={(event) => {
                      if (event.key === "Enter") open(run);
                    }}
                    tabIndex={0}
                  >
                    <span className="flex items-center justify-between gap-3">
                      <span className="min-w-0 truncate">
                        {run.caseTitle ?? run.caseId}
                      </span>
                      <span className="shrink-0">
                        <RunStatusBadge status={run.status} />
                      </span>
                    </span>
                    <span className="truncate text-caption text-muted-foreground tabular-nums">
                      {[
                        agent ? shortId(run.deploymentId) : run.agentSlug,
                        formatDuration(run.durationMs),
                        formatCost(run.costMicroUsd),
                        formatStarted(run.startedAt),
                      ].join(" · ")}
                    </span>
                  </li>
                ))}
              </ul>
            </SettingsCard>
            <SettingsCard className="max-sm:hidden" table>
              <ScrollArea
                orientation="horizontal"
                viewportClassName="scroll-fade-x"
              >
                <Table className="min-w-[800px]">
                  <TableHeader>
                    <TableRow>
                      <TableHead>Case</TableHead>
                      {agent ? (
                        <TableHead className="w-28">Deployment</TableHead>
                      ) : (
                        <TableHead className="w-40">Agent</TableHead>
                      )}
                      <TableHead className="w-44">Status</TableHead>
                      <TableHead className="w-20 text-right">
                        Duration
                      </TableHead>
                      <TableHead className="w-16 text-right">Cost</TableHead>
                      <TableHead className="w-28 text-right">Started</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {items.map((run, index) => (
                      <TableRow
                        className="cursor-pointer"
                        index={index}
                        key={run.id}
                        onClick={() => open(run)}
                        onFocus={() =>
                          prefetchTrace(queryClient, organizationId, run.id)
                        }
                        onKeyDown={(event) => {
                          if (event.key === "Enter") open(run);
                        }}
                        onMouseEnter={() =>
                          prefetchTrace(queryClient, organizationId, run.id)
                        }
                        tabIndex={0}
                      >
                        <TableCell className="max-w-0">
                          <span className="flex min-w-0 flex-col">
                            <span className="truncate">
                              {run.caseTitle ?? run.caseId}
                            </span>
                            <span className="truncate text-caption text-muted-foreground">
                              Run {run.number} · {shortId(run.id)}
                            </span>
                          </span>
                        </TableCell>
                        {agent ? (
                          <TableCell className="max-w-0">
                            <code className="block truncate font-mono text-caption text-foreground">
                              {shortId(run.deploymentId)}
                            </code>
                          </TableCell>
                        ) : (
                          <TableCell className="max-w-0">
                            <span className="flex min-w-0 flex-col">
                              <span className="truncate">{run.agentSlug}</span>
                              <span className="truncate text-caption text-muted-foreground">
                                {shortId(run.deploymentId)}
                              </span>
                            </span>
                          </TableCell>
                        )}
                        <TableCell>
                          <RunStatusBadge status={run.status} />
                        </TableCell>
                        <TableCell className="text-right whitespace-nowrap tabular-nums">
                          {formatDuration(run.durationMs)}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {formatCost(run.costMicroUsd)}
                        </TableCell>
                        <TableCell className="text-right whitespace-nowrap text-muted-foreground tabular-nums">
                          {formatStarted(run.startedAt)}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </ScrollArea>
            </SettingsCard>
            {runs.hasNextPage && !runs.isPlaceholderData ? (
              <div className="flex justify-center">
                <Button
                  disabled={runs.isFetchingNextPage}
                  onClick={() => void runs.fetchNextPage()}
                  size="compact"
                  variant="secondary"
                >
                  Load older runs
                </Button>
              </div>
            ) : null}
          </>
        )}
      </SettingsSection>
    </SettingsStacked>
  );
}
