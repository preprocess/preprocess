import {
  CASE_GROUPS,
  CASE_STATUSES,
  parseOrganizationId,
  unassignedGroups,
  type Case,
} from "./case";
import {
  liveAssigneeCandidates,
  liveCase,
  liveCaseAccess,
  liveCaseRights,
  liveCaseRoom,
  liveCaseRoomPage,
  liveSetAssignees,
  liveStartCase,
  liveUploadFile,
  type AssigneeCandidate,
  type CaseAccess,
  type CaseRights,
  liveAgentsPage,
  liveCasesPage,
  liveSyncSeed,
} from "./case-api";
import { loadCaseDirectory } from "./case-directory";
import type { CaseRoomState } from "./case-room-state";
import { getCaseFiles, getCaseRoom } from "./case-room-data";
import {
  AWAITING_NONE,
  UNASSIGNED_ANY,
  type CasesGrouping,
  type CasesInboxSearch,
} from "./case-inbox-search";
import {
  parseAgentId,
  parseCaseId,
  type AgentId,
  type CaseId,
} from "./agent-case-ref";
import { SEED_AGENTS, SEED_PEOPLE, createCaseSeed } from "./case-seed";
import {
  getOrgAgent,
  listOrgAgents,
  type OrgAgentDetail,
  toOrgAgentDetail,
} from "../agents/list-org-agents";
import { activeOrganization } from "../../lib/active-organization";
import { pageFolds } from "../../lib/page-folds";
import { openSyncConnection, syncReady } from "../../lib/sync/connection";
import { toOrgAgent as syncedOrgAgent } from "../agents/live-agents";
import { currentScenario } from "../../scenarios/current-scenario";
import type { ScenarioState } from "../../scenarios/scenarios";

/** One group in the filtered list, with its size across every batch. */
export type CaseListGroup = {
  readonly key: string;
  readonly total: number;
};

/** The case list as the search shows it, filtered, grouped and sorted. */
export type CaseListPage = {
  readonly rows: readonly Case[];
  readonly groups: readonly CaseListGroup[];
  readonly total: number;
  /** Agents with at least one case, for the agent filter. */
  readonly agents: readonly string[];
  readonly counts: CaseFacetCounts;
  /** The Awaiting filter's options: group names, and "none" where offered. */
  readonly awaitingOptions: readonly string[];
  /** The Needs assignment filter's options; empty hides the filter. */
  readonly assignmentOptions: readonly string[];
  /** Whether the organization has any cases at all, before filters. */
  readonly hasCases: boolean;
};

export type CaseNeighbors = {
  readonly prev: Case | null;
  readonly next: Case | null;
  /** 1-based position in the list, or 0 when the case is not in it. */
  readonly index: number;
  readonly total: number;
};

const SEED_ORG = parseOrganizationId("org_seed");

type CasesScenario = ScenarioState<"cases">;

/** Cases the "few" scenario keeps from the seed. */
const FEW_CASES = 3;

/** The live list reads the API; every other state is seeded. */
const live = () => currentScenario().cases === "live";

function seedCases(scenario: CasesScenario): readonly Case[] {
  switch (scenario) {
    case "seeded":
      return createCaseSeed(SEED_ORG);
    case "few":
      return createCaseSeed(SEED_ORG).slice(0, FEW_CASES);
    case "live":
    case "empty":
    case "load-error":
      return [];
    default: {
      const exhaustive: never = scenario;
      return exhaustive;
    }
  }
}

const seeded = new Map<CasesScenario, readonly Case[]>();

/** Seeded case table for the active scenario. */
function seededCases(): readonly Case[] {
  const scenario = currentScenario().cases;
  let cases = seeded.get(scenario);
  if (!cases) {
    cases = seedCases(scenario);
    seeded.set(scenario, cases);
  }
  return cases;
}

export function caseGroupKey(item: Case, grouping: CasesGrouping): string {
  switch (grouping) {
    case "status":
      return item.status;
    case "agent":
      return item.agentId;
    case "none":
      return "all";
    default: {
      const _exhaustive: never = grouping;
      return _exhaustive;
    }
  }
}

function groupRank(key: string, grouping: CasesGrouping): number {
  if (grouping !== "status") return 0;
  return CASE_STATUSES.indexOf(key as (typeof CASE_STATUSES)[number]);
}

/** The tab and the search text, without the Filter menu's facets. */
function matchesView(item: Case, search: CasesInboxSearch, query: string) {
  if ((item.previewBranch !== null) !== (search.env === "previews")) {
    return false;
  }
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
  if (search.agent.length > 0 && !search.agent.includes(item.agentId)) {
    return false;
  }
  if (search.status.length > 0 && !search.status.includes(item.status)) {
    return false;
  }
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

/** How many cases have each filter value. */
export type CaseFacetCounts = {
  /** Cases per status under the search and filters, whatever the tab. */
  readonly status: Readonly<Record<string, number>>;
  readonly agent: Readonly<Record<string, number>>;
  readonly awaiting: Readonly<Record<string, number>>;
  /** Cases needing assignment, by uncovered group, and "any" for all of them. */
  readonly unassigned: Readonly<Record<string, number>>;
};

/**
 * Counts for the Filter menu, over the cases the tab and search show. The
 * facets themselves don't narrow them, so a value's count stays put while
 * other values are picked.
 */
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

/** Every case the search selects, in display order: by group, then by time. */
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
      const delta = timeOf(left, search) - timeOf(right, search);
      return search.dir === "asc" ? delta : -delta;
    });
}

/** What the Filter menu offers beside agents and statuses. */
export type CaseListOptions = {
  readonly awaiting: readonly string[];
  readonly assignment: readonly string[];
};

/** The seeded filter options: every seeded team, and "none" and "any". */
export const SEEDED_LIST_OPTIONS: CaseListOptions = {
  awaiting: [AWAITING_NONE, ...CASE_GROUPS],
  assignment: [UNASSIGNED_ANY, ...CASE_GROUPS],
};

/**
 * The list as the search shows it, from every case held locally: filtered,
 * grouped, sorted and counted in memory, so a view or filter change never
 * waits on the network. Rows of collapsed groups are left out, but `groups`
 * still lists every group with its full total, so their headers draw.
 */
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
    if (last?.key === key) {
      groups[groups.length - 1] = { key, total: last.total + 1 };
    } else {
      groups.push({ key, total: 1 });
    }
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

/**
 * The agent whose cases a page shows. Seeded cases name agents the API
 * doesn't have, so a seeded scenario stands one in by its slug.
 */
export async function getCaseAgent(
  slug: string,
): Promise<OrgAgentDetail | null> {
  return caseAgent(slug, await getOrgAgent({ data: slug }));
}

function caseAgent(
  slug: string,
  agent: OrgAgentDetail | null,
): OrgAgentDetail | null {
  if (agent || (live() && currentScenario()["case-work"] === "live"))
    return agent;
  return {
    id: slug,
    agentId: slug,
    name: slug,
    productionBranch: "main",
    productionDeploymentId: null,
    production: null,
  };
}

export function getOrgCase(
  agentId: string,
  caseId: string,
): Promise<Case | null> {
  if (live()) return liveCase({ data: caseId });
  return Promise.resolve(
    seededCases().find(
      (item) => item.agentId === agentId && item.id === caseId,
    ) ?? null,
  );
}

/**
 * Marking a case complete or reopening it, where the scenario allows it:
 * only seeded cases, since the API has no such change.
 */
export function orgCaseStatusSetter() {
  return live() ? null : setOrgCaseStatus;
}

/** Sets a seeded case's status. Sticks in memory until the dev server restarts. */
function setOrgCaseStatus(
  agentId: string,
  caseId: string,
  status: Case["status"],
): Promise<Case | null> {
  let updated: Case | null = null;
  const next = seededCases().map((item) => {
    if (item.agentId !== agentId || item.id !== caseId) return item;
    updated = {
      ...item,
      status,
      // Only a waiting case waits on anyone.
      awaiting: status === "Waiting" ? item.awaiting : [],
      updatedAt: new Date().toISOString(),
    };
    return updated;
  });
  seeded.set(currentScenario().cases, next);
  return Promise.resolve(updated);
}

/** The cases before and after this one in the list the search selects. */
export function caseNeighbors(
  all: readonly Case[],
  search: CasesInboxSearch,
  caseId: string,
): CaseNeighbors {
  const ordered = orderedCases(all, search);
  // Case links may name the agent by id or slug; the case id is unique.
  const index = ordered.findIndex((item) => item.id === caseId);
  return {
    prev: index > 0 ? (ordered[index - 1] ?? null) : null,
    next: index >= 0 ? (ordered[index + 1] ?? null) : null,
    index: index + 1,
    total: ordered.length,
  };
}

/**
 * What the signed-in person may do to cases. Seeded scenarios act as an
 * Admin who operates every seeded agent.
 */
export function getCaseAccess(): Promise<CaseAccess> {
  if (live()) return liveCaseAccess();
  return Promise.resolve({ canAssign: true, startAgents: [...SEED_AGENTS] });
}

/*
 * Page loaders. The case list itself is never loaded here: live, it comes
 * from live sync (live-cases.ts); seeded, the loaders hand the seeded table
 * over, so a seeded write shows after the router reloads.
 */

/** Cases the seeded scenario holds; null when the list is live. */
export const seededCaseTable = (): readonly Case[] | null =>
  live() ? null : seededCases();

/** Live cases' people and groups, loaded with the page so rows don't wait. */
const caseDirectory = () => (live() ? loadCaseDirectory() : null);

/** The first sync frames, unless this tab already holds current rows. */
const syncSeed = () =>
  live() && !syncReady() ? liveSyncSeed({ data: ["case"] }) : null;

/**
 * What the case list needs besides the cases: the person's case access, and
 * with `agentSlug`, the agent itself. None of it depends on the search, so
 * a view or filter change runs no loader. With the page folds on
 * (lib/page-folds.ts), live, it reads them in one API call instead.
 */
export async function loadCasesPage(agentSlug: string | null = null) {
  if (live() && (await pageFolds())) return foldedCasesPage(agentSlug);
  const [agent, access, directory, seed] = await Promise.all([
    agentSlug ? getCaseAgent(agentSlug) : null,
    getCaseAccess(),
    caseDirectory(),
    syncSeed(),
  ]);
  return { agent, access, directory, seed, seeded: seededCaseTable() };
}

/** An agent from the tab's synced rows, or null when they don't hold it. */
function syncedAgent(slug: string): OrgAgentDetail | null {
  const organizationId = activeOrganization();
  const row = organizationId
    ? openSyncConnection(organizationId)
        ?.agents.rows()
        .find((agent) => agent.slug === slug)
    : undefined;
  return row ? syncedOrgAgent(row) : null;
}

/**
 * The live case list's reads in one API call: the person's case rights, the
 * people and groups cases name, with `agentSlug` the agent, and the first
 * sync frames, agents' with cases'. A navigation in a tab that holds synced
 * rows, and the agent's row with `agentSlug`, doesn't wait for that call:
 * the page paints from the tab's rows, and rights and the directory follow
 * as promises. The rights meet the synced agents (useStartAgents), so no
 * agent notice reloads the page.
 */
async function foldedCasesPage(agentSlug: string | null) {
  const agent = agentSlug === null ? null : syncedAgent(agentSlug);
  if (syncReady() && (agentSlug === null || agent)) {
    const page = liveCasesPage({ data: { need: [], agent: null } });
    const rights = page.then((read) => read.rights);
    const directory = page.then((read) => read.directory);
    // Their failures show where the page reads them, not as unhandled ones.
    rights.catch(() => undefined);
    directory.catch(() => undefined);
    return { agent, rights, directory, seed: null, seeded: null };
  }
  const page = await liveCasesPage({
    data: { need: syncReady() ? [] : ["case", "agent"], agent: agentSlug },
  });
  return {
    agent:
      agentSlug === null
        ? null
        : caseAgent(
            agentSlug,
            page.agent
              ? toOrgAgentDetail(page.agent, page.agent.production)
              : null,
          ),
    rights: page.rights,
    directory: page.directory,
    seed: page.frames,
    seeded: null,
  };
}

/**
 * The agents list: live, the person's case rights and the first sync frames
 * in one API call (the agents are synced rows, so the page needs no agents
 * read); seeded, the seeded agents.
 */
export async function loadAgentsPage() {
  if (live()) {
    if (await pageFolds()) {
      const page = await liveAgentsPage({
        data: syncReady() ? [] : ["agent"],
      });
      return { rights: page.rights, seed: page.frames, seeded: null };
    }
    const [rights, seed] = await Promise.all([
      liveCaseRights(),
      syncReady() ? null : liveSyncSeed({ data: ["agent"] }),
    ]);
    return { rights, seed, seeded: null };
  }
  const rights: CaseRights = { canAssign: true, operates: [...SEED_AGENTS] };
  return { rights, seed: null, seeded: await listOrgAgents() };
}

const roomsShown = new Map<string, CaseRoomState>();

/** An agent's shell before its read settles: the slug the case row names. */
function placeholderAgent(slug: string): OrgAgentDetail {
  return {
    id: slug,
    agentId: slug,
    name: slug,
    productionBranch: "main",
    productionDeploymentId: null,
    production: null,
  };
}

/**
 * The case room: its agent, the person's case access and the case's files,
 * and the room's work as a promise, so the room paints before the case's
 * runtime answers. The case itself and its neighbors come from the case list.
 */
export async function loadCaseRoomPage(agentId: string, caseId: string) {
  if (currentScenario()["case-work"] === "live") {
    const { caseRoomFast } = await import("../../lib/case-room-fast");
    const room = liveCaseRoom(caseId);
    // Its failure shows where the room shows it, not as an unhandled one.
    room.catch(() => undefined);
    // Browser only: the server never shares one user's room with another.
    if (typeof document !== "undefined")
      room.then(
        (read) => roomsShown.set(caseId, read),
        () => undefined,
      );
    const pageRead = liveCaseRoomPage({ data: { agent: agentId, caseId } });
    pageRead.catch(() => undefined);
    const directoryRead = caseDirectory();
    const seedRead = syncSeed();
    const flags = await caseRoomFast().catch(() => ({
      fast: false,
      cache: false,
      shell: false,
    }));
    const shown =
      flags.cache && typeof document !== "undefined"
        ? roomsShown.get(caseId)
        : undefined;
    // Browser navigations only: the server render keeps the awaited loader
    // until the cold-load regression behind the shell is fixed (PRE-240).
    if (flags.shell && typeof document !== "undefined") {
      // The shell paints from the tab's synced agent, or from the slug the
      // case row names until the agent read settles. The rights, files and
      // agent follow as promises, and the room's work streams in after.
      const synced = syncedAgent(agentId);
      return {
        agent: synced ?? placeholderAgent(agentId),
        agentPending: synced === null,
        agentRead: pageRead.then((page) => page.agent),
        room,
        work: shown ?? null,
        access: pageRead.then((page) => page.access),
        files: pageRead.then((page) => page.files),
        directory: directoryRead,
        seed: await seedRead,
        seeded: seededCaseTable(),
      };
    }
    const [page, directory, seed] = await Promise.all([
      pageRead,
      directoryRead,
      seedRead,
    ]);
    return {
      agent: live() ? page.agent : await getCaseAgent(agentId),
      room,
      // Settled when the flag is on, so the document carries the thread and
      // a preloaded navigation doesn't skeleton. Null on the old path. A
      // return visit shows what this tab showed, while the read settles.
      work: flags.fast ? (shown ?? (await room)) : null,
      access: page.access,
      files: page.files,
      directory,
      seed,
      seeded: seededCaseTable(),
    };
  }
  const [agent, room, access, files, directory, seed] = await Promise.all([
    getCaseAgent(agentId),
    getCaseRoom(agentId, caseId),
    getCaseAccess(),
    getCaseFiles(agentId, caseId),
    caseDirectory(),
    syncSeed(),
  ]);
  return {
    agent,
    room: Promise.resolve(room),
    work: null,
    access,
    files,
    directory,
    seed,
    seeded: seededCaseTable(),
  };
}

/**
 * Starts a case by hand: uploads the files, then starts the case with them
 * and the text. Seeded, the case joins the seeded list until the dev server
 * restarts.
 */
export async function startCase(input: {
  agentId: string;
  text: string;
  files: readonly File[];
}): Promise<{ agentId: AgentId; caseId: CaseId }> {
  const text = input.text.trim();
  if (!live()) {
    const now = new Date().toISOString();
    const item: Case = {
      id: parseCaseId(
        `cas_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`,
      ),
      agentId: parseAgentId(input.agentId),
      orgId: SEED_ORG,
      title: null,
      status: "Active",
      awaiting: [],
      assignees: [],
      externalId: null,
      costCents: 0,
      previewBranch: null,
      createdAt: now,
      updatedAt: now,
    };
    seeded.set(currentScenario().cases, [item, ...seededCases()]);
    return { agentId: item.agentId, caseId: item.id };
  }
  const files: string[] = [];
  for (const file of input.files) {
    const form = new FormData();
    form.set("file", file);
    files.push(await liveUploadFile({ data: form }));
  }
  const caseId = await liveStartCase({
    data: {
      agent: input.agentId,
      text,
      files,
      idempotencyKey: crypto.randomUUID(),
    },
  });
  return { agentId: parseAgentId(input.agentId), caseId: parseCaseId(caseId) };
}

/** The people a case can be assigned to: everyone who can see it. */
export function assigneeCandidates(
  item: Case,
): Promise<readonly AssigneeCandidate[]> {
  if (live()) return liveAssigneeCandidates({ data: item.agentId });
  return Promise.resolve(
    SEED_PEOPLE.map((person) => ({
      id: person.id,
      name: person.name,
      email: person.email,
    })),
  );
}

/** Replaces a case's assignees; seeded, until the dev server restarts. */
export async function setCaseAssignees(
  item: Case,
  ids: readonly string[],
): Promise<void> {
  if (live()) {
    const result = await liveSetAssignees({
      data: { caseId: item.id, userIds: [...ids] },
    });
    if (!result.ok) throw new Error(result.message);
    return;
  }
  seeded.set(
    currentScenario().cases,
    seededCases().map((row) =>
      row.agentId === item.agentId && row.id === item.id
        ? {
            ...row,
            assignees: SEED_PEOPLE.filter((person) => ids.includes(person.id)),
            updatedAt: new Date().toISOString(),
          }
        : row,
    ),
  );
}
