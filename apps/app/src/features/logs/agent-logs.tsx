import { Badge } from "@preprocess/ui/components/badge";
import { Button } from "@preprocess/ui/components/button";
import { ScrollArea } from "@preprocess/ui/components/scroll-area";
import { Tabs, TabsItem } from "@preprocess/ui/components/tabs";
import { fontWeights } from "@preprocess/ui/lib/font-weight";
import { ChevronDown } from "@preprocess/ui/lib/icons";
import { cn } from "@preprocess/ui/lib/utils";
import { LEVELS, type LogLevel } from "@preprocess/logs";
import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useEffect, useState } from "react";

import {
  LogsArt,
  NoResultsArt,
  NotDeployedArt,
} from "../../components/empty-art";

import { parseAgentCaseRef } from "../agent-cases/agent-case-ref";
import { useOrganizationId } from "../auth/auth-context";
import { ApiError, orgApi } from "../auth/client";
import { preloadWholeLog, wholeLog } from "./whole-log";
import {
  SettingsCard,
  SettingsEmpty,
  SettingsError,
  SettingsSearchField,
  SettingsSection,
  SettingsSkeletonRows,
} from "../settings/kit";

/**
 * An agent's run logs across its cases and deployments (design doc 09): the
 * newest first, a level filter with counts over what is loaded, a search the
 * API runs, and older pages on request. For Developers, Owners and Admins.
 */

export type Log = {
  readonly id: string;
  readonly at: string;
  readonly agentId: string | null;
  readonly deploymentId: string | null;
  readonly caseId: string | null;
  readonly source: "platform" | "agent";
  readonly level: LogLevel;
  readonly kind: string;
  readonly message: string;
  readonly durationMs: number | null;
  readonly traceId: string | null;
  readonly spanId: string | null;
  // The case run the record belongs to, whose trace it links.
  readonly runId?: string | null;
  readonly error: {
    readonly message: string;
    readonly why?: string;
    readonly fix?: string;
    readonly status?: number;
  } | null;
  readonly data: Readonly<Record<string, unknown>>;
  // Data too large to list, fetched whole when the row opens.
  readonly dataTruncated?: boolean;
};

type LogPage = { logs: Log[]; cursor: string | null };

type Filter = "all" | LogLevel;

const PAGE = 500;

const LEVEL_LABEL: Record<LogLevel, string> = {
  error: "Errors",
  warn: "Warnings",
  info: "Info",
  debug: "Debug",
};

const LEVEL_NAME: Record<LogLevel, string> = {
  error: "error",
  warn: "warning",
  info: "info",
  debug: "debug",
};

const LEVEL_BADGE = {
  error: { color: "red", label: "Error" },
  warn: { color: "amber", label: "Warning" },
  info: { color: "gray", label: "Info" },
  debug: { color: "gray", label: "Debug" },
} as const;

const FILTERS: readonly Filter[] = ["all", ...[...LEVELS].reverse()] as const;

const countFormat = new Intl.NumberFormat();
const timeFormat = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

function useDebounced(value: string, ms: number) {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return debounced;
}

function logsPath(agentId: string, search: string, cursor?: string) {
  const query = new URLSearchParams({ agent: agentId, limit: String(PAGE) });
  if (search) query.set("search", search);
  if (cursor) query.set("cursor", cursor);
  return `/logs?${query}`;
}

export function AgentLogs({ agentSlug }: Readonly<{ agentSlug: string }>) {
  const organizationId = useOrganizationId();
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const search = useDebounced(query.trim(), 300);
  const pages = useInfiniteQuery({
    queryKey: ["agent-logs", organizationId, agentSlug, search],
    initialPageParam: null as { agentId: string; cursor: string } | null,
    queryFn: async ({ pageParam }) => {
      const agentId =
        pageParam?.agentId ??
        (
          await orgApi<{ id: string }>(
            organizationId,
            `/agents/${encodeURIComponent(agentSlug)}`,
          )
        ).id;
      const page = await orgApi<LogPage>(
        organizationId,
        logsPath(agentId, search, pageParam?.cursor),
      );
      return { agentId, ...page };
    },
    getNextPageParam: (page) =>
      page.cursor ? { agentId: page.agentId, cursor: page.cursor } : undefined,
    placeholderData: (previous) => previous,
  });
  const state = pages.data
    ? pages.isFetchNextPageError
      ? { kind: "failed" as const, error: pages.error }
      : {
          kind: "ready" as const,
          logs: pages.data.pages.flatMap((page) => page.logs),
          cursor: pages.data.pages.at(-1)?.cursor ?? null,
        }
    : pages.isError
      ? pages.error instanceof ApiError && pages.error.status === 404
        ? { kind: "missing" as const }
        : { kind: "failed" as const, error: pages.error }
      : { kind: "loading" as const };
  const loadingOlder = pages.isFetchingNextPage;
  const loadOlder = () => pages.fetchNextPage();

  const logs = state.kind === "ready" ? state.logs : [];
  const counts = new Map<Filter, number>([["all", logs.length]]);
  for (const log of logs)
    counts.set(log.level, (counts.get(log.level) ?? 0) + 1);
  const shown =
    filter === "all" ? logs : logs.filter((log) => log.level === filter);
  const more = state.kind === "ready" && state.cursor !== null;

  return (
    <SettingsSection
      className="[contain:inline-size]"
      description="Console output, errors and platform events from this agent's cases in the last 7 days, newest first."
      title="Logs"
    >
      <div className="flex flex-col gap-3 md:flex-row md:items-center">
        <ScrollArea
          className="min-w-0 md:shrink-0"
          orientation="horizontal"
          viewportClassName="scroll-fade-x"
        >
          <div className="w-max">
            <Tabs
              aria-label="Log level"
              onSelect={(index) => setFilter(FILTERS[index] ?? "all")}
              selectedIndex={Math.max(0, FILTERS.indexOf(filter))}
            >
              {FILTERS.map((value, index) => {
                const count = counts.get(value) ?? 0;
                const label = value === "all" ? "All" : LEVEL_LABEL[value];
                return (
                  <TabsItem
                    index={index}
                    key={value}
                    label={`${label} ${countFormat.format(count)}${more ? "+" : ""}`}
                  />
                );
              })}
            </Tabs>
          </div>
        </ScrollArea>
        <SettingsSearchField
          className="md:min-w-48 md:flex-1"
          label="Search logs"
          onChange={setQuery}
          placeholder="Search messages"
          value={query}
        />
      </div>
      {state.kind === "loading" ? (
        <SettingsCard>
          <SettingsSkeletonRows count={6} />
        </SettingsCard>
      ) : state.kind === "missing" ? (
        <SettingsEmpty
          art={<NotDeployedArt />}
          description="Logs appear here after this agent has a deployment and works cases."
          title="Deploy this agent first"
        />
      ) : state.kind === "failed" ? (
        <SettingsError error={state.error} />
      ) : shown.length === 0 ? (
        <SettingsEmpty
          action={
            search ? (
              <Button
                onClick={() => setQuery("")}
                size="sm"
                variant="secondary"
              >
                Clear search
              </Button>
            ) : undefined
          }
          art={!search && filter === "all" ? <LogsArt /> : <NoResultsArt />}
          description={
            search
              ? "No log entries match this query."
              : filter === "all"
                ? "Run logs appear here as soon as this agent works a case."
                : `No ${LEVEL_NAME[filter]} entries were recorded in this range.`
          }
          title={
            search
              ? "No matching logs"
              : filter === "all"
                ? "No logs yet"
                : `No ${LEVEL_NAME[filter]} logs`
          }
        />
      ) : (
        <LogList agentSlug={agentSlug} logs={shown} />
      )}
      {more ? (
        <div className="flex justify-center">
          <Button
            disabled={loadingOlder}
            onClick={() => void loadOlder()}
            type="button"
            variant="secondary"
          >
            {loadingOlder ? "Loading…" : "Load older logs"}
          </Button>
        </div>
      ) : null}
    </SettingsSection>
  );
}

/**
 * Logs as rows in one card; a row opens to show its details. With
 * `agentNames` (agent id to name) each message names its agent, or Platform.
 */
export function LogList({
  logs,
  agentSlug,
  agentNames,
}: Readonly<{
  logs: readonly Log[];
  agentSlug?: string;
  agentNames?: ReadonlyMap<string, string>;
}>) {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <SettingsCard className="flex flex-col divide-y divide-border/60 [contain:inline-size]">
      {logs.map((log) => (
        <LogRow
          agentName={
            agentNames
              ? ((log.agentId && agentNames.get(log.agentId)) ?? "Platform")
              : undefined
          }
          agentSlug={agentSlug}
          key={log.id}
          log={log}
          onToggle={() => setOpen(open === log.id ? null : log.id)}
          open={open === log.id}
        />
      ))}
    </SettingsCard>
  );
}

function LogRow({
  log,
  open,
  onToggle,
  agentSlug,
  agentName,
}: Readonly<{
  log: Log;
  open: boolean;
  onToggle: () => void;
  agentSlug?: string;
  agentName?: string;
}>) {
  const at = new Date(log.at);
  const badge = LEVEL_BADGE[log.level];
  const details: [string, ReactNode][] = [
    ["Kind", log.kind],
    ["Source", log.source === "agent" ? "Agent code" : "Platform"],
    ...(log.deploymentId
      ? ([["Deployment", log.deploymentId]] as [string, string][])
      : []),
    ...(log.durationMs !== null
      ? ([["Duration", `${countFormat.format(log.durationMs)} ms`]] as [
          string,
          string,
        ][])
      : []),
    ...(log.runId
      ? ([
          [
            "Trace",
            <Link
              className="underline-offset-2 hover:underline"
              key="trace"
              params={{ runId: log.runId }}
              search={agentSlug ? { agent: agentSlug } : {}}
              to="/settings/organization/observability/$runId"
            >
              {log.traceId ?? log.runId}
            </Link>,
          ],
        ] as [string, ReactNode][])
      : log.traceId
        ? ([["Trace", log.traceId]] as [string, ReactNode][])
        : []),
    ...(log.error?.why ? ([["Why", log.error.why]] as [string, string][]) : []),
    ...(log.error?.fix ? ([["Fix", log.error.fix]] as [string, string][]) : []),
  ];
  const organizationId = useOrganizationId();
  const client = useQueryClient();
  const preload = () => preloadWholeLog(client, organizationId, log);
  const whole = useQuery({
    ...wholeLog(organizationId, log.id),
    enabled: open && log.dataTruncated === true,
  });
  const fields = whole.data?.data ?? log.data;
  const data = Object.keys(fields).length
    ? JSON.stringify(fields, null, 2)
    : null;
  return (
    <div className="flex flex-col">
      <button
        aria-expanded={open}
        className="flex min-h-11 w-full items-center gap-3 px-5 py-2 text-left outline-none hover:bg-hover focus-visible:bg-hover max-sm:flex-wrap max-sm:gap-y-1"
        onClick={onToggle}
        onFocus={preload}
        onPointerEnter={preload}
        type="button"
      >
        <time
          className="w-28 shrink-0 text-caption text-muted-foreground tabular-nums max-sm:order-2 max-sm:w-auto"
          dateTime={log.at}
          title={at.toLocaleString()}
        >
          {timeFormat.format(at)}
        </time>
        <Badge className="shrink-0 max-sm:order-1" color={badge.color}>
          {badge.label}
        </Badge>
        <span
          className={cn(
            "min-w-0 flex-1 text-body text-foreground max-sm:order-4 max-sm:basis-full",
            open ? "break-words whitespace-pre-wrap" : "truncate",
          )}
        >
          {agentName ? `${agentName} · ${log.message}` : log.message}
        </span>
        <ChevronDown
          aria-hidden="true"
          className={cn(
            "shrink-0 text-muted-foreground transition-transform duration-150 max-sm:order-3 max-sm:ml-auto",
            open && "rotate-180",
          )}
          size={16}
        />
      </button>
      {open ? (
        <div className="flex flex-col gap-3 px-5 pt-1 pb-4 sm:pl-36">
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-caption">
            {log.caseId ? (
              <>
                <dt className="text-muted-foreground">Case</dt>
                <dd className="min-w-0 truncate text-foreground">
                  {agentSlug ? (
                    <Link
                      className="underline-offset-2 hover:underline"
                      params={parseAgentCaseRef({
                        agentId: agentSlug,
                        caseId: log.caseId,
                      })}
                      to="/agents/$agentId/cases/$caseId"
                    >
                      {log.caseId}
                    </Link>
                  ) : (
                    log.caseId
                  )}
                </dd>
              </>
            ) : null}
            {details.map(([label, value]) => (
              <div className="contents" key={label}>
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="min-w-0 break-words text-foreground">{value}</dd>
              </div>
            ))}
          </dl>
          {data ? (
            <ScrollArea
              className="max-h-64 rounded-lg bg-muted"
              orientation="both"
            >
              <pre
                className="px-3 py-2 font-mono text-caption text-foreground"
                style={{ fontVariationSettings: fontWeights.normal }}
              >
                {data}
              </pre>
            </ScrollArea>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
