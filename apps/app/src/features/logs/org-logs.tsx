"use client";

import { Button } from "@preprocess/ui/components/button";
import { ScrollArea } from "@preprocess/ui/components/scroll-area";
import { Tabs, TabsItem } from "@preprocess/ui/components/tabs";
import { LEVELS, type LogLevel } from "@preprocess/logs";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { LogsArt, NoResultsArt } from "../../components/empty-art";
import { useOrganizationId } from "../auth/auth-context";
import { orgApi } from "../auth/client";
import { FilterSelect } from "../observability/runs-view";
import {
  SettingsCard,
  SettingsEmpty,
  SettingsError,
  SettingsSearchField,
  SettingsSection,
  SettingsSkeletonRows,
} from "../settings/kit";
import { type Log, LogList } from "./agent-logs";

/**
 * Run logs across the organization's agents (PRE-186): today's agent Logs,
 * widened to every agent with an Agent filter. Counts are over what is
 * loaded; each message names its agent, or Platform.
 */

type Filter = "all" | LogLevel;

const PAGE = 100;
const ALL = "all";

const LEVEL_LABEL: Record<LogLevel, string> = {
  error: "Errors",
  warn: "Warnings",
  info: "Info",
  debug: "Debug",
};

const FILTERS: readonly Filter[] = ["all", ...[...LEVELS].reverse()];
const countFormat = new Intl.NumberFormat();

function useDebounced(value: string, ms: number) {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return debounced;
}

export function OrgLogs() {
  const organizationId = useOrganizationId();
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [agent, setAgent] = useState(ALL);
  const search = useDebounced(query.trim(), 300);
  const agents = useQuery({
    queryKey: ["agents", organizationId],
    meta: { notices: ["agents"] },
    queryFn: () =>
      orgApi<{ id: string; slug: string }[]>(organizationId, "/agents"),
  });
  const logs = useInfiniteQuery({
    queryKey: ["org-logs", organizationId, agent, search],
    queryFn: ({ pageParam }) => {
      const q = new URLSearchParams({ limit: String(PAGE) });
      q.set(agent === ALL ? "agents" : "agent", agent === ALL ? "true" : agent);
      if (search) q.set("search", search);
      if (pageParam) q.set("cursor", pageParam);
      return orgApi<{ logs: Log[]; cursor: string | null }>(
        organizationId,
        "/logs?" + q.toString(),
      );
    },
    initialPageParam: "",
    getNextPageParam: (last) => last.cursor ?? undefined,
    placeholderData: (previous) => previous,
  });
  const names = new Map((agents.data ?? []).map((a) => [a.id, a.slug]));
  const all = logs.data?.pages.flatMap((p) => p.logs) ?? [];
  const counts = new Map<Filter, number>([["all", all.length]]);
  for (const log of all)
    counts.set(log.level, (counts.get(log.level) ?? 0) + 1);
  const shown =
    filter === "all" ? all : all.filter((log) => log.level === filter);
  const more = logs.hasNextPage;

  return (
    <SettingsSection className="[contain:inline-size]">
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
        <FilterSelect
          className="w-40"
          label="Agent"
          onChange={setAgent}
          options={[
            { value: ALL, label: "All agents" },
            ...(agents.data ?? []).map((a) => ({ value: a.id, label: a.slug })),
          ]}
          value={agent}
        />
      </div>
      {logs.isPending ? (
        <SettingsCard>
          <SettingsSkeletonRows count={6} />
        </SettingsCard>
      ) : logs.isError ? (
        <SettingsError error={logs.error} />
      ) : all.length === 0 && !search && agent === ALL ? (
        <SettingsEmpty
          art={<LogsArt />}
          description="Agents haven't worked a case yet."
          title="No logs yet"
        />
      ) : shown.length === 0 ? (
        <SettingsEmpty
          action={
            <Button
              onClick={() => {
                setQuery("");
                setFilter("all");
                setAgent(ALL);
              }}
              size="sm"
              variant="secondary"
            >
              Clear filters
            </Button>
          }
          art={<NoResultsArt />}
          description="Try other filters."
          title="No matching logs"
        />
      ) : (
        <LogList agentNames={names} logs={shown} />
      )}
      {more ? (
        <div className="flex justify-center">
          <Button
            disabled={logs.isFetchingNextPage}
            onClick={() => void logs.fetchNextPage()}
            size="compact"
            variant="secondary"
          >
            Load older logs
          </Button>
        </div>
      ) : null}
    </SettingsSection>
  );
}
