// The list's search state, copied from
// apps/app/src/features/agent-cases/case-inbox-search.ts.
import type { CaseStatus } from "./case";

export const AWAITING_NONE = "none";
export const UNASSIGNED_ANY = "any";

export const CASES_VIEWS = ["all", "active", "waiting", "done"] as const;
export type CasesView = (typeof CASES_VIEWS)[number];

/** The tab order (spec 14a): everything, then what needs people. */
export const VIEW_ORDER: readonly CasesView[] = [
  "all",
  "waiting",
  "active",
  "done",
];

export const VIEW_LABEL: Record<CasesView, string> = {
  all: "All",
  active: "Active",
  waiting: "Waiting",
  done: "Done",
};

export const CASES_GROUPINGS = ["status", "agent", "none"] as const;
export type CasesGrouping = (typeof CASES_GROUPINGS)[number];

export const GROUPING_LABEL: Record<CasesGrouping, string> = {
  status: "Status",
  agent: "Agent",
  none: "No grouping",
};

export type CasesSortField = "updatedAt" | "createdAt";
export type CasesSortDirection = "asc" | "desc";
export type CasesEnvironment = "production" | "previews";

export type CasesInboxSearch = {
  readonly env: CasesEnvironment;
  readonly view: CasesView;
  readonly group: CasesGrouping;
  readonly q: string;
  readonly agent: readonly string[];
  readonly status: readonly CaseStatus[];
  readonly awaiting: readonly string[];
  readonly unassigned: readonly string[];
  readonly sort: CasesSortField;
  readonly dir: CasesSortDirection;
};

export const DEFAULT_CASES_SEARCH: CasesInboxSearch = {
  env: "production",
  view: "all",
  group: "status",
  q: "",
  agent: [],
  status: [],
  awaiting: [],
  unassigned: [],
  sort: "updatedAt",
  dir: "desc",
};

/**
 * The search a rendered list was computed for, as one string. Both spikes put
 * it on the rows' container (data-rendered-key) in the same render that draws
 * the rows, so the benchmark knows when the list shows a new search.
 */
export function renderKey(
  search: CasesInboxSearch,
  collapsed: ReadonlySet<string>,
): string {
  return [
    search.env,
    search.view,
    search.group,
    search.q,
    search.agent.join(","),
    search.status.join(","),
    search.awaiting.join(","),
    search.unassigned.join(","),
    search.sort,
    search.dir,
    [...collapsed].sort().join(","),
  ].join("|");
}

// ─── URL search params (case-inbox-search.ts parseCasesSearch etc.) ────────

export type CasesSearchParams = {
  env?: CasesEnvironment;
  view?: CasesView;
  group?: CasesGrouping;
  q?: string;
  agent?: string | readonly string[];
  status?: string | readonly string[];
  awaiting?: string | readonly string[];
  unassigned?: string | readonly string[];
  sort?: CasesSortField;
  dir?: CasesSortDirection;
};

function asStringList(value: unknown): string[] {
  if (typeof value === "string") {
    return value
      .split(",")
      .map((item) => item.trim())
      .filter((item) => item.length > 0);
  }
  if (Array.isArray(value)) return value.flatMap((item) => asStringList(item));
  return [];
}

const STATUSES: readonly string[] = ["Waiting", "Active", "Done"];

export function parseCasesSearch(raw: unknown): CasesInboxSearch {
  const record = (typeof raw === "object" && raw !== null ? raw : {}) as Record<
    string,
    unknown
  >;
  const view = record.view;
  const group = record.group;
  return {
    env: record.env === "previews" ? "previews" : DEFAULT_CASES_SEARCH.env,
    view:
      typeof view === "string" &&
      (CASES_VIEWS as readonly string[]).includes(view)
        ? (view as CasesView)
        : "all",
    group:
      typeof group === "string" &&
      (CASES_GROUPINGS as readonly string[]).includes(group)
        ? (group as CasesGrouping)
        : DEFAULT_CASES_SEARCH.group,
    q: typeof record.q === "string" ? record.q : "",
    agent: asStringList(record.agent),
    status: asStringList(record.status).filter((s) =>
      STATUSES.includes(s),
    ) as CaseStatus[],
    awaiting: asStringList(record.awaiting),
    unassigned: asStringList(record.unassigned),
    sort: record.sort === "createdAt" ? "createdAt" : "updatedAt",
    dir: record.dir === "asc" ? "asc" : "desc",
  };
}

export function casesSearchForUrl(search: CasesInboxSearch): CasesSearchParams {
  const next: CasesSearchParams = {};
  if (search.env !== DEFAULT_CASES_SEARCH.env) next.env = search.env;
  if (search.view !== DEFAULT_CASES_SEARCH.view) next.view = search.view;
  if (search.group !== DEFAULT_CASES_SEARCH.group) next.group = search.group;
  if (search.q.trim()) next.q = search.q;
  if (search.agent.length > 0) next.agent = [...search.agent];
  if (search.status.length > 0) next.status = [...search.status];
  if (search.awaiting.length > 0) next.awaiting = [...search.awaiting];
  if (search.unassigned.length > 0) next.unassigned = [...search.unassigned];
  if (search.sort !== DEFAULT_CASES_SEARCH.sort) next.sort = search.sort;
  if (search.dir !== DEFAULT_CASES_SEARCH.dir) next.dir = search.dir;
  return next;
}
