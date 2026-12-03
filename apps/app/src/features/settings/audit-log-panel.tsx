"use client";

// Security › Audit log: whether the daily check found the hash chain and its
// signed daily manifests in agreement, then every recorded action, newest
// first, filtered by the API.

import { Badge } from "@preprocess/ui/components/badge";
import { Button } from "@preprocess/ui/components/button";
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
import { cn } from "@preprocess/ui/lib/utils";
import {
  keepPreviousData,
  useInfiniteQuery,
  useQuery,
} from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { CouldntLoadArt, NoResultsArt } from "../../components/empty-art";
import { useOrganizationId } from "../auth/auth-context";
import { apiFetch, orgApi } from "../auth/client";
import {
  SettingsCard,
  SettingsEmpty,
  SettingsRow,
  SettingsRows,
  SettingsSearchField,
  SettingsSection,
  SettingsSkeletonRows,
  SkeletonLine,
} from "./kit";
import {
  auditVerificationQuery,
  breakDetail,
  formatDay,
} from "./audit-verification";
import { SettingsStacked } from "./settings-widgets";

type AuditEvent = {
  id: string;
  seq: number;
  occurredAt: string;
  actorType: "person" | "agent" | "api_key" | "platform";
  actorId: string;
  action: string;
  targetType: string | null;
  targetId: string | null;
};

const PAGE = 50;

const WHEN = [
  { value: "24h", label: "Last 24 hours", hours: 24 },
  { value: "7d", label: "Last 7 days", hours: 24 * 7 },
  { value: "30d", label: "Last 30 days", hours: 24 * 30 },
  { value: "90d", label: "Last 90 days", hours: 24 * 90 },
  { value: "all", label: "All time", hours: null },
] as const;

const ACTIONS = [
  { value: "all", label: "All actions" },
  { value: "organization", label: "Organization" },
  { value: "people", label: "People" },
  { value: "deployments", label: "Deployments" },
  { value: "guardrails", label: "Guardrails" },
  { value: "secrets", label: "Secrets" },
  { value: "identity", label: "Identity" },
  { value: "billing", label: "Billing" },
  { value: "data", label: "Data" },
] as const;

type Filters = { search: string; who: string; action: string; when: string };

const DEFAULT_FILTERS: Filters = {
  search: "",
  who: "anyone",
  action: "all",
  when: "30d",
};

const when = new Intl.DateTimeFormat("en", {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});
const timeOnly = new Intl.DateTimeFormat("en", {
  hour: "numeric",
  minute: "2-digit",
});
const sameDay = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() &&
  a.getMonth() === b.getMonth() &&
  a.getDate() === b.getDate();

// Who acted, as the API filters it: a person or API key by id, or the
// platform and directory sync by kind.
function eventsQuery(filters: Filters, before: number | undefined) {
  const params = new URLSearchParams({ order: "desc", limit: String(PAGE) });
  if (before !== undefined) params.set("before", String(before));
  const [kind, id] = filters.who.split(":");
  if (id) params.set("actor", id);
  else if (kind === "platform" || kind === "directory_sync")
    params.set("actorType", kind);
  if (filters.action !== "all") params.set("actionGroup", filters.action);
  const hours = WHEN.find((option) => option.value === filters.when)?.hours;
  if (hours)
    params.set("from", new Date(Date.now() - hours * 3_600_000).toISOString());
  const search = filters.search.trim();
  if (search) params.set("search", search);
  return params.toString();
}

// Centres the event's row in whichever list is showing (the table, or the
// stacked list on a narrow screen) and moves focus to it.
const showEvent = (seq: number) => {
  const row = [
    ...document.querySelectorAll<HTMLElement>(`[data-event-seq="${seq}"]`),
  ].find((element) => element.offsetParent !== null);
  if (!row) return;
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  row.scrollIntoView({
    behavior: reduced ? "instant" : "smooth",
    block: "center",
  });
  row.focus({ preventScroll: true });
};

const ROW_FOCUS =
  "outline-none focus-visible:ring-1 focus-visible:ring-(--focus-ring) focus-visible:ring-inset";

function Integrity({
  onShow,
  organizationId,
}: {
  onShow: (seq: number) => void;
  organizationId: string;
}) {
  const last = useQuery(auditVerificationQuery(organizationId)).data;
  return (
    <SettingsRows>
      <SettingsRow
        description="Hash chain, checked daily after each signed manifest"
        label="Integrity"
        value={
          last === undefined ? (
            <SkeletonLine role="caption" width={160} />
          ) : last === null ? (
            <span className="text-caption text-muted-foreground">
              Not verified yet
            </span>
          ) : last.ok ? (
            <span className="flex flex-col items-start gap-0.5">
              <Badge color="green" variant="dot">
                Verified
              </Badge>
              <span className="text-caption text-muted-foreground">
                {`Verified through ${formatDay(last.checkedThroughDay ?? last.verifiedAt.slice(0, 10))}`}
              </span>
            </span>
          ) : (
            <span className="flex flex-col items-start gap-0.5">
              <Badge color="red" variant="dot">
                Chain broken
              </Badge>
              {last.firstBreak ? (
                <>
                  <span className="text-caption text-destructive">
                    {breakDetail(last.firstBreak)}
                  </span>
                  <a
                    className="text-caption text-foreground underline underline-offset-2"
                    href={`#event-${last.firstBreak.seq}`}
                    onClick={(click) => {
                      click.preventDefault();
                      onShow(last.firstBreak!.seq);
                    }}
                  >
                    Show event
                  </a>
                </>
              ) : null}
            </span>
          )
        }
      />
    </SettingsRows>
  );
}

function FilterSelect({
  label,
  className,
  value,
  onChange,
  options,
}: {
  label: string;
  className: string;
  value: string;
  onChange: (value: string) => void;
  options: readonly { value: string; label: string }[];
}) {
  return (
    <Select onValueChange={(next) => onChange(String(next))} value={value}>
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

// People and API keys by id, for the Who column and filter.
function useActors(organizationId: string) {
  const people = useQuery({
    queryKey: ["members", organizationId, "names"],
    meta: { notices: ["directory", "settings:members"] },
    queryFn: () =>
      orgApi<{ userId: string; name: string }[]>(organizationId, "/members"),
    select: (members) =>
      new Map(members.map((member) => [member.userId, member.name])),
  });
  const keys = useQuery({
    queryKey: ["api-keys", organizationId],
    meta: { notices: ["settings:api-keys"] },
    queryFn: () =>
      apiFetch<{ apiKeys: { id: string; name: string | null }[] }>(
        `/api/auth/api-key/list?organizationId=${encodeURIComponent(organizationId)}&sortBy=createdAt&sortDirection=desc`,
      ).then((body) => body.apiKeys),
  });
  const keyNames = new Map(
    (keys.data ?? []).map((key) => [key.id, key.name ?? key.id]),
  );
  const options = [
    { value: "anyone", label: "Anyone" },
    ...[...(people.data ?? new Map<string, string>())].map(([id, name]) => ({
      value: `person:${id}`,
      label: name,
    })),
    ...[...keyNames].map(([id, name]) => ({
      value: `api_key:${id}`,
      label: `API key ${name}`,
    })),
    { value: "platform", label: "Preprocess" },
    { value: "directory_sync", label: "Directory sync" },
  ];
  const name = (event: AuditEvent) => {
    switch (event.actorType) {
      case "person":
        return people.data?.get(event.actorId) ?? event.actorId;
      case "api_key":
        return `API key ${keyNames.get(event.actorId) ?? event.actorId}`;
      case "platform":
        return event.actorId === "scim" || event.actorId.startsWith("scim:")
          ? "Directory sync"
          : "Preprocess";
      default:
        return event.actorId;
    }
  };
  return { options, name };
}

function Events({
  marked,
  onMark,
  organizationId,
}: {
  marked: number | null;
  onMark: (seq: number | null) => void;
  organizationId: string;
}) {
  const [filters, setFilters] = useState(DEFAULT_FILTERS);
  useEffect(() => onMark(null), [filters, onMark]);
  const [search, setSearch] = useState("");
  useEffect(() => {
    const timer = setTimeout(
      () => setFilters((current) => ({ ...current, search })),
      200,
    );
    return () => clearTimeout(timer);
  }, [search]);
  const set = (change: Partial<Filters>) =>
    setFilters((current) => ({ ...current, ...change }));
  const actors = useActors(organizationId);
  const events = useInfiniteQuery({
    queryKey: ["audit-events", organizationId, filters],
    initialPageParam: undefined as number | undefined,
    queryFn: ({ pageParam }) =>
      orgApi<{ events: AuditEvent[]; next: number | null }>(
        organizationId,
        `/audit-events?${eventsQuery(filters, pageParam)}`,
      ),
    getNextPageParam: (page) => page.next ?? undefined,
    placeholderData: keepPreviousData,
  });
  const filtered =
    search.trim() !== "" ||
    filters.who !== DEFAULT_FILTERS.who ||
    filters.action !== DEFAULT_FILTERS.action ||
    filters.when !== DEFAULT_FILTERS.when;
  const list = events.data?.pages.flatMap((page) => page.events);

  return (
    <SettingsSection title="Events">
      <div className="flex flex-col gap-3 md:flex-row md:items-center">
        <SettingsSearchField
          className="md:min-w-48 md:flex-1"
          label="Search actions and targets"
          onChange={setSearch}
          placeholder="Search actions and targets"
          value={search}
        />
        <div className="flex flex-wrap gap-2">
          <FilterSelect
            className="max-sm:min-w-0 sm:w-40"
            label="Who"
            onChange={(who) => set({ who })}
            options={actors.options}
            value={filters.who}
          />
          <FilterSelect
            className="max-sm:min-w-0 sm:w-36"
            label="Action"
            onChange={(action) => set({ action })}
            options={ACTIONS}
            value={filters.action}
          />
          <FilterSelect
            className="max-sm:min-w-0 sm:w-36"
            label="When"
            onChange={(next) => set({ when: next })}
            options={WHEN}
            value={filters.when}
          />
        </div>
      </div>
      {events.isError && !events.isFetchNextPageError ? (
        <SettingsEmpty
          action={
            <Button
              onClick={() => void events.refetch()}
              size="sm"
              type="button"
              variant="secondary"
            >
              Try again
            </Button>
          }
          art={<CouldntLoadArt />}
          description="Something went wrong. Try again."
          title="Couldn't load the audit log"
        />
      ) : list === undefined ? (
        <SettingsCard>
          <SettingsSkeletonRows count={8} />
        </SettingsCard>
      ) : list.length === 0 ? (
        <SettingsEmpty
          action={
            filtered ? (
              <Button
                onClick={() => {
                  setSearch("");
                  setFilters(DEFAULT_FILTERS);
                }}
                size="sm"
                type="button"
                variant="secondary"
              >
                Clear filters
              </Button>
            ) : undefined
          }
          art={<NoResultsArt />}
          description="Try other filters."
          title="No matching events"
        />
      ) : (
        <>
          <SettingsCard className="sm:hidden">
            <ul className="divide-y divide-border [contain:inline-size]">
              {list.map((event) => {
                const at = new Date(event.occurredAt);
                return (
                  <li
                    aria-current={event.seq === marked ? "true" : undefined}
                    className={cn(
                      "flex flex-col gap-0.5 px-5 py-3",
                      ROW_FOCUS,
                      event.seq === marked && "bg-active",
                    )}
                    data-event-seq={event.seq}
                    key={event.id}
                    onClick={() => event.seq !== marked && onMark(null)}
                    tabIndex={-1}
                  >
                    <span className="flex items-baseline justify-between gap-3">
                      <code className="min-w-0 truncate font-mono text-caption text-foreground">
                        {event.action}
                      </code>
                      <time
                        className="shrink-0 whitespace-nowrap text-caption text-muted-foreground tabular-nums"
                        dateTime={event.occurredAt}
                      >
                        {(sameDay(at, new Date()) ? timeOnly : when).format(at)}
                      </time>
                    </span>
                    <span className="id-text truncate text-caption text-muted-foreground">
                      {event.targetId
                        ? `${actors.name(event)} · ${event.targetId}`
                        : actors.name(event)}
                    </span>
                  </li>
                );
              })}
            </ul>
          </SettingsCard>
          <SettingsCard className="max-sm:hidden" table>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-40">When</TableHead>
                  <TableHead className="w-40">Who</TableHead>
                  <TableHead>Action</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {list.map((event, index) => (
                  <TableRow
                    aria-current={event.seq === marked ? "true" : undefined}
                    className={cn(
                      ROW_FOCUS,
                      event.seq === marked && "bg-active",
                    )}
                    data-event-seq={event.seq}
                    index={index}
                    key={event.id}
                    onClick={() => event.seq !== marked && onMark(null)}
                    tabIndex={-1}
                  >
                    <TableCell className="text-muted-foreground tabular-nums">
                      <time dateTime={event.occurredAt}>
                        {when.format(new Date(event.occurredAt))}
                      </time>
                    </TableCell>
                    <TableCell>
                      <span
                        className="id-text block md:max-w-40 md:truncate"
                        title={event.actorId}
                      >
                        {actors.name(event)}
                      </span>
                    </TableCell>
                    <TableCell>
                      <span className="flex min-w-0 flex-col">
                        <code className="w-fit font-mono text-caption text-foreground">
                          {event.action}
                        </code>
                        {event.targetId ? (
                          <span className="id-text text-caption text-muted-foreground [overflow-wrap:anywhere]">
                            {event.targetId}
                          </span>
                        ) : null}
                      </span>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </SettingsCard>
          {events.hasNextPage ? (
            <div className="flex justify-center">
              <Button
                disabled={events.isFetchingNextPage}
                onClick={() => void events.fetchNextPage()}
                size="compact"
                type="button"
                variant="secondary"
              >
                Load older events
              </Button>
            </div>
          ) : null}
        </>
      )}
    </SettingsSection>
  );
}

export function AuditLogPanel() {
  const organizationId = useOrganizationId();
  const [marked, setMarked] = useState<number | null>(null);
  return (
    <SettingsStacked>
      <Integrity
        onShow={(seq) => {
          setMarked(seq);
          showEvent(seq);
        }}
        organizationId={organizationId}
      />
      <Events
        marked={marked}
        onMark={setMarked}
        organizationId={organizationId}
      />
    </SettingsStacked>
  );
}
