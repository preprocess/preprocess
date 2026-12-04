// Filter, group, sort and count the cases in memory. Copied from
// apps/app/src/features/agent-cases/list-org-cases.ts (caseGroupKey through
// caseListPage, lines 124-300 at 58ed096) and the list flattening from
// case-inbox.tsx (listEntries, entrySize). Both spikes call this same code,
// so the benchmark compares rendering, not list logic.
//
// One change, behind SORT_MODE: the app parses both timestamps with
// Date.parse inside the sort comparator ("parse", verbatim). "iso" compares
// the ISO strings, which sort the same, without parsing.
import { CASE_STATUSES, unassignedGroups, type Case } from "./case";
import {
  AWAITING_NONE,
  UNASSIGNED_ANY,
  type CasesGrouping,
  type CasesInboxSearch,
} from "./search";

export type SortMode = "parse" | "iso";

let SORT_MODE: SortMode = "iso";
export function setSortMode(mode: SortMode) {
  SORT_MODE = mode;
}

export type CaseListGroup = { readonly key: string; readonly total: number };

export type CaseFacetCounts = {
  readonly status: Readonly<Record<string, number>>;
  readonly agent: Readonly<Record<string, number>>;
  readonly awaiting: Readonly<Record<string, number>>;
  readonly unassigned: Readonly<Record<string, number>>;
};

export type CaseListPage = {
  readonly rows: readonly Case[];
  readonly groups: readonly CaseListGroup[];
  readonly total: number;
  readonly agents: readonly string[];
  readonly counts: CaseFacetCounts;
  readonly awaitingOptions: readonly string[];
  readonly assignmentOptions: readonly string[];
  readonly hasCases: boolean;
};

export type CaseListOptions = {
  readonly awaiting: readonly string[];
  readonly assignment: readonly string[];
};

export function caseGroupKey(item: Case, grouping: CasesGrouping): string {
  switch (grouping) {
    case "status":
      return item.status;
    case "agent":
      return item.agentId;
    case "none":
      return "all";
  }
}

function groupRank(key: string, grouping: CasesGrouping): number {
  if (grouping !== "status") return 0;
  return CASE_STATUSES.indexOf(key as (typeof CASE_STATUSES)[number]);
}

function matchesView(item: Case, search: CasesInboxSearch, query: string) {
  if ((item.previewBranch !== null) !== (search.env === "previews"))
    return false;
  if (search.view === "active" && item.status !== "Active") return false;
  if (search.view === "waiting" && item.status !== "Waiting") return false;
  if (search.view === "done" && item.status !== "Done") return false;
  if (!query) return true;
  const haystack =
    `${item.title ?? ""} ${item.agentId} ${item.id} ${item.externalId ?? ""} ${item.awaiting.join(" ")} ${item.assignees.map((assignee) => assignee.name).join(" ")}`.toLowerCase();
  return haystack.includes(query);
}

function matches(item: Case, search: CasesInboxSearch, query: string) {
  if (!matchesView(item, search, query)) return false;
  if (search.agent.length > 0 && !search.agent.includes(item.agentId))
    return false;
  if (search.status.length > 0 && !search.status.includes(item.status))
    return false;
  if (search.awaiting.length > 0) {
    const wantsNone = search.awaiting.includes(AWAITING_NONE);
    const hit =
      item.awaiting.length === 0
        ? wantsNone
        : item.awaiting.some((group) => search.awaiting.includes(group));
    if (!hit) return false;
  }
  if (search.unassigned.length > 0) {
    const uncovered = unassignedGroups(item);
    const hit =
      (search.unassigned.includes(UNASSIGNED_ANY) && uncovered.length > 0) ||
      uncovered.some((group) => search.unassigned.includes(group));
    if (!hit) return false;
  }
  return true;
}

function facetCounts(
  all: readonly Case[],
  search: CasesInboxSearch,
): CaseFacetCounts {
  const query = search.q.trim().toLowerCase();
  const status: Record<string, number> = {};
  const agent: Record<string, number> = {};
  const awaiting: Record<string, number> = {};
  const unassigned: Record<string, number> = {};
  const bump = (counts: Record<string, number>, key: string) => {
    counts[key] = (counts[key] ?? 0) + 1;
  };
  const anyStatus = { ...search, view: "all" as const, status: [] };
  for (const item of all) {
    if (matches(item, anyStatus, query)) bump(status, item.status);
    if (!matchesView(item, search, query)) continue;
    bump(agent, item.agentId);
    if (item.awaiting.length === 0) bump(awaiting, AWAITING_NONE);
    for (const group of item.awaiting) bump(awaiting, group);
    const uncovered = unassignedGroups(item);
    if (uncovered.length > 0) bump(unassigned, UNASSIGNED_ANY);
    for (const group of uncovered) bump(unassigned, group);
  }
  return { status, agent, awaiting, unassigned };
}

function timeOf(item: Case, search: CasesInboxSearch) {
  const time = Date.parse(item[search.sort]);
  return Number.isNaN(time) ? 0 : time;
}

function compareTime(left: Case, right: Case, search: CasesInboxSearch) {
  if (SORT_MODE === "parse")
    return timeOf(left, search) - timeOf(right, search);
  const a = left[search.sort];
  const b = right[search.sort];
  return a < b ? -1 : a > b ? 1 : 0;
}

export function orderedCases(
  all: readonly Case[],
  search: CasesInboxSearch,
): Case[] {
  const query = search.q.trim().toLowerCase();
  return all
    .filter((item) => matches(item, search, query))
    .sort((left, right) => {
      const leftKey = caseGroupKey(left, search.group);
      const rightKey = caseGroupKey(right, search.group);
      if (leftKey !== rightKey) {
        const rank =
          groupRank(leftKey, search.group) - groupRank(rightKey, search.group);
        return rank !== 0 ? rank : leftKey.localeCompare(rightKey);
      }
      const delta = compareTime(left, right, search);
      return search.dir === "asc" ? delta : -delta;
    });
}

export function caseListPage(
  all: readonly Case[],
  search: CasesInboxSearch,
  collapsed: ReadonlySet<string>,
  options: CaseListOptions,
): CaseListPage {
  const ordered = orderedCases(all, search);
  const groups: CaseListGroup[] = [];
  for (const item of ordered) {
    const key = caseGroupKey(item, search.group);
    const last = groups.at(-1);
    if (last?.key === key)
      groups[groups.length - 1] = { key, total: last.total + 1 };
    else groups.push({ key, total: 1 });
  }
  return {
    rows: ordered.filter(
      (item) => !collapsed.has(caseGroupKey(item, search.group)),
    ),
    groups,
    total: ordered.length,
    agents: [...new Set(all.map((item) => item.agentId))].sort(),
    counts: facetCounts(all, search),
    awaitingOptions: options.awaiting,
    assignmentOptions: options.assignment,
    hasCases: all.length > 0,
  };
}

// ─── Flattening for the virtual list (case-inbox.tsx) ──────────────────────

export const ROW_HEIGHT = 40;
export const HEADER_HEIGHT = 36;
export const ITEM_GAP = 4;
export const LIST_PADDING = 8;

export type ListEntry =
  | { kind: "header"; key: string; total: number; collapsed: boolean }
  | { kind: "row"; item: Case; row: number };

export function listEntries(
  rows: readonly Case[],
  groups: CaseListPage["groups"],
  grouping: CasesGrouping,
  collapsed: ReadonlySet<string>,
): { entries: ListEntry[]; shown: Case[] } {
  const entries: ListEntry[] = [];
  const shown: Case[] = [];
  const pushRow = (item: Case) => {
    entries.push({ kind: "row", item, row: shown.length });
    shown.push(item);
  };
  if (grouping === "none") {
    rows.forEach(pushRow);
    return { entries, shown };
  }
  const byGroup = new Map<string, Case[]>();
  for (const item of rows) {
    const key = caseGroupKey(item, grouping);
    const list = byGroup.get(key);
    if (list) list.push(item);
    else byGroup.set(key, [item]);
  }
  for (const group of groups) {
    const isCollapsed = collapsed.has(group.key);
    entries.push({
      kind: "header",
      key: group.key,
      total: group.total,
      collapsed: isCollapsed,
    });
    if (isCollapsed) continue;
    (byGroup.get(group.key) ?? []).forEach(pushRow);
  }
  return { entries, shown };
}

export function entrySize(entry: ListEntry | undefined) {
  return (entry?.kind === "header" ? HEADER_HEIGHT : ROW_HEIGHT) + ITEM_GAP;
}
