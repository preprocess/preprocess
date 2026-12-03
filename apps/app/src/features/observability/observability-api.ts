import {
  keepPreviousData,
  useInfiniteQuery,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";

import { currentScenario } from "../../scenarios/current-scenario";
import { useOrganizationId } from "../auth/auth-context";
import { orgApi } from "../auth/client";

// Observability's runs and traces (PRE-186), read from the API's runs index
// (GET /runs, /runs/health, /runs/{id}) as paged queries.

export type RunStatus =
  "running" | "waiting" | "completed" | "failed" | "halted" | "cancelled";

export type Run = {
  id: string;
  number: number;
  caseId: string;
  caseTitle: string | null;
  agentId: string;
  agentSlug: string;
  deploymentId: string;
  status: RunStatus;
  startedAt: string;
  endedAt: string | null;
  durationMs: number;
  costMicroUsd: number;
  traceId: string;
};

export type Health = {
  runs: number;
  failed: number;
  medianMs: number | null;
  p95Ms: number | null;
  costMicroUsd: number;
};

export type StepKind =
  | "run"
  | "ocr"
  | "model"
  | "tool"
  | "mcp"
  | "decide"
  | "approval"
  | "answer"
  | "error";

export type Step = {
  id: string;
  parentId: string | null;
  kind: StepKind;
  name: string;
  startMs: number;
  durationMs: number | null;
  status: "passed" | "failed" | "waiting";
  error: string | null;
  retry: number | null;
  tokensIn: number | null;
  tokensOut: number | null;
  costMicroUsd: number | null;
  stopReason: string | null;
  server: string | null;
  input: string | null;
  output: string | null;
};

export type Trace = {
  run: Run & { runs: number };
  purgedAt: string | null;
  steps: Step[] | null;
};

// The Status select: one value may stand for several statuses. A cancelled
// run shows as Halted.
export const STATUS_FILTERS = {
  any: { label: "Any status", statuses: [] },
  running: { label: "Running", statuses: ["running"] },
  waiting: { label: "Waiting on a person", statuses: ["waiting"] },
  completed: { label: "Completed", statuses: ["completed"] },
  failed: { label: "Failed", statuses: ["failed"] },
  halted: { label: "Halted", statuses: ["halted", "cancelled"] },
  "failed-or-halted": {
    label: "Failed or halted",
    statuses: ["failed", "halted", "cancelled"],
  },
} as const satisfies Record<
  string,
  { label: string; statuses: readonly RunStatus[] }
>;
export type StatusFilter = keyof typeof STATUS_FILTERS;

export const WHEN = {
  hour: { label: "Last hour", ms: 3_600_000 },
  day: { label: "Last 24 hours", ms: 86_400_000 },
  week: { label: "Last 7 days", ms: 7 * 86_400_000 },
  month: { label: "Last 30 days", ms: 30 * 86_400_000 },
} as const;
export type When = keyof typeof WHEN;

export type RunFilters = {
  agent?: string;
  deployment?: string;
  status: StatusFilter;
  when: When;
  search: string;
};

const PAGE = 50;

// The window's start, rounded to the minute so one filter keeps one key.
const since = (when: When) =>
  new Date(
    Math.floor((Date.now() - WHEN[when].ms) / 60_000) * 60_000,
  ).toISOString();

const query = (filters: RunFilters, extra: Record<string, string> = {}) => {
  const q = new URLSearchParams({ from: since(filters.when), ...extra });
  if (filters.agent) q.set("agent", filters.agent);
  if (filters.deployment) q.set("deployment", filters.deployment);
  const statuses = STATUS_FILTERS[filters.status].statuses;
  if (statuses.length) q.set("status", statuses.join(","));
  if (filters.search) q.set("search", filters.search);
  return q.toString();
};

// Seeded states: a read that never settles, or one that fails.
const scenario = <T>(read: () => Promise<T>): Promise<T> => {
  const state = currentScenario().observability;
  if (state === "loading") return new Promise<T>(() => undefined);
  if (state === "error") return Promise.reject(new Error("seeded failure"));
  return read();
};

const runsKey = (org: string, f: RunFilters) => [
  "runs",
  org,
  f.agent ?? "",
  f.deployment ?? "",
  f.status,
  f.when,
  f.search,
];

export const runMatches = (run: Run, f: RunFilters) => {
  const statuses: readonly RunStatus[] = STATUS_FILTERS[f.status].statuses;
  if (statuses.length && !statuses.includes(run.status)) return false;
  if (f.deployment && run.deploymentId !== f.deployment) return false;
  if (f.agent && run.agentSlug !== f.agent && run.agentId !== f.agent)
    return false;
  const s = f.search.toLowerCase();
  if (!s) return true;
  return (
    (run.caseTitle ?? "").toLowerCase().includes(s) ||
    [run.id, run.caseId, run.traceId].some((id) =>
      id.toLowerCase().startsWith(s),
    )
  );
};

type Page = { items: Run[]; cursor: string | null };

/**
 * One filter set's runs, newest first, an older page at a time. A new filter
 * paints at once from rows already held (the same window, fewer filters),
 * filtered here, while the API answers for the exact set.
 */
export function useRuns(filters: RunFilters, scope: Pick<RunFilters, "agent">) {
  const organizationId = useOrganizationId();
  const queryClient = useQueryClient();
  return useInfiniteQuery({
    queryKey: runsKey(organizationId, filters),
    queryFn: ({ pageParam }) =>
      scenario(() =>
        orgApi<Page>(
          organizationId,
          "/runs?" +
            query(filters, {
              limit: String(PAGE),
              ...(pageParam ? { cursor: pageParam } : {}),
            }),
        ),
      ),
    initialPageParam: "",
    getNextPageParam: (last) => last.cursor ?? undefined,
    placeholderData: (previous) => {
      const held = queryClient.getQueryData<{
        pages: Page[];
        pageParams: string[];
      }>(
        runsKey(organizationId, {
          ...scope,
          status: "any",
          when: filters.when,
          search: "",
        }),
      );
      if (!held) return previous;
      const items = held.pages
        .flatMap((p) => p.items)
        .filter((run) => runMatches(run, filters));
      return { pages: [{ items, cursor: null }], pageParams: [""] };
    },
  });
}

export function useRunHealth(filters: Pick<RunFilters, "agent" | "when">) {
  const organizationId = useOrganizationId();
  return useQuery({
    queryKey: ["run-health", organizationId, filters.agent ?? "", filters.when],
    queryFn: () =>
      scenario(() =>
        orgApi<Health>(
          organizationId,
          "/runs/health?" + query({ ...filters, status: "any", search: "" }),
        ),
      ),
    placeholderData: keepPreviousData,
  });
}

const traceQuery = (organizationId: string, runId: string) => ({
  queryKey: ["trace", organizationId, runId],
  queryFn: () =>
    scenario(() =>
      orgApi<Trace>(organizationId, "/runs/" + encodeURIComponent(runId)),
    ),
  staleTime: 30_000,
});

export function useTrace(runId: string) {
  return useQuery(traceQuery(useOrganizationId(), runId));
}

/** Loads a trace on intent (hover, focus) so opening it paints at once. */
export function prefetchTrace(
  queryClient: QueryClient,
  organizationId: string,
  runId: string,
) {
  void queryClient.prefetchQuery(traceQuery(organizationId, runId));
}

/** A case's runs, oldest first, for the case room's Open trace. */
export function useCaseRuns(caseId: string, enabled: boolean) {
  const organizationId = useOrganizationId();
  return useQuery({
    queryKey: ["case-runs", organizationId, caseId],
    enabled,
    queryFn: () =>
      orgApi<{ items: { id: string; number: number }[] }>(
        organizationId,
        "/cases/" + encodeURIComponent(caseId) + "/runs",
      ),
  });
}

/* Formatting */

const integer = new Intl.NumberFormat("en");
const money = new Intl.NumberFormat("en", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

export const formatCount = (n: number) => integer.format(n);

// An id as rows show it, its prefix and last six characters; search takes the
// whole id.
export const shortId = (id: string) =>
  id.replace(/^([a-z]+_).*(.{6})$/, "$1$2");

export const formatCost = (microUsd: number) => money.format(microUsd / 1e6);

/** "18 s", "1 m 06 s", "2 h 05 m"; under 10 s with a tenth. */
export function formatDuration(ms: number) {
  const s = ms / 1000;
  if (s < 10) return (Math.round(s * 10) / 10).toFixed(1) + " s";
  if (s < 60) return Math.round(s) + " s";
  const total = Math.round(s);
  const pad = (n: number) => String(n).padStart(2, "0");
  if (total < 3600)
    return Math.floor(total / 60) + " m " + pad(total % 60) + " s";
  return (
    Math.floor(total / 3600) +
    " h " +
    pad(Math.floor((total % 3600) / 60)) +
    " m"
  );
}

const timeOfDay = new Intl.DateTimeFormat("en", {
  hour: "numeric",
  minute: "2-digit",
});
const timeWithSeconds = new Intl.DateTimeFormat("en", {
  hour: "numeric",
  minute: "2-digit",
  second: "2-digit",
});
const dateAndTime = new Intl.DateTimeFormat("en", {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

/**
 * The time today ("4:56 PM"), else the date and time ("Dec 2, 3:00 PM").
 * `seconds` adds them to today's time, as a trace shows it.
 */
export function formatStarted(
  iso: string,
  { now = new Date(), seconds = false }: { now?: Date; seconds?: boolean } = {},
) {
  const at = new Date(iso);
  if (at.toDateString() !== now.toDateString()) return dateAndTime.format(at);
  return (seconds ? timeWithSeconds : timeOfDay).format(at);
}
