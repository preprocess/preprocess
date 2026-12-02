import {
  SYNC_ENTITIES,
  type ServerMessage,
  type SyncEntity,
} from "@preprocess/sync/protocol";
import { createServerFn, createServerOnlyFn } from "@tanstack/react-start";

import { parseAgentId, parseCaseId } from "./agent-case-ref";
import {
  CASE_STATUSES,
  parseOrganizationId,
  type Case,
  type CaseStatus,
} from "./case";
import type {
  ApprovalDecision,
  CaseRoomState,
  RoomApproval,
  RoomMemory,
  RoomOption,
  WriteResult,
} from "./case-room-state";
import { staleAfterWrite } from "../../lib/data-changed";
import { seedTrim } from "../../lib/seed-trim";
import {
  type ApiAgent,
  type ApiDeployment,
  orgAgent,
  type OrgAgentDetail,
} from "../agents/list-org-agents";

/**
 * The case list and the case room from /v1, as server functions. The data
 * functions (`list-org-cases.ts`, `case-room-data.ts`) call these when the
 * scenario is live, and serve seeded states otherwise.
 */

type ApiStatus =
  | "queued"
  | "running"
  | "waiting"
  | "halted"
  | "completed"
  | "failed"
  | "cancelled";

/**
 * How the list groups the API's statuses. A halted case needs a person to
 * rerun it once the limit changes, so it waits; a failed or cancelled one is
 * over.
 */
const API_STATUSES: Record<CaseStatus, readonly ApiStatus[]> = {
  Waiting: ["waiting", "halted"],
  Active: ["queued", "running"],
  Done: ["completed", "failed", "cancelled"],
};

export const appStatus = (status: ApiStatus): CaseStatus =>
  CASE_STATUSES.find((s) => API_STATUSES[s].includes(status)) ?? "Active";

export type ApiGroup = { id: string; slug: string; name: string };

type ApiCaseSummary = {
  id: string;
  agent: { id: string; slug: string };
  deployment: {
    id: string;
    environment: "production" | "preview";
    branch: string | null;
  };
  status: ApiStatus;
  waitingOn: ApiGroup | null;
  assignees: { id: string; name: string }[];
  title: string | null;
  costUsd: number;
  createdAt: string;
  updatedAt: string;
};

type ApiCaseList = {
  items: ApiCaseSummary[];
  nextCursor: string | null;
  counts: Record<ApiStatus, number>;
  facets?: {
    agent?: Record<string, Record<ApiStatus, number>>;
    waitingOn?: Record<string, Record<ApiStatus, number>>;
  };
};

export type ApiMember = {
  userId: string;
  name: string;
  email: string;
  groups: ApiGroup[];
};

const server = createServerOnlyFn(() => import("../../server/api.server"));

/** GETs a /v1 route; with `notFound`, a 404 returns it instead of throwing. */
async function getJson<T>(path: string, ...notFound: [] | [T]): Promise<T> {
  const { activeOrgJson } = await server();
  return activeOrgJson<T>(
    path,
    notFound.length > 0 ? { notFound: notFound[0] } : {},
  );
}

async function send(path: string, init: RequestInit = {}) {
  const { activeOrgRequest } = await server();
  return activeOrgRequest(path, init);
}

/** The API's error code and message, or a plain one when it sent none. */
async function apiError(response: Response) {
  const body = (await response.json().catch(() => null)) as {
    error?: { code?: string; message?: string };
  } | null;
  return {
    code: body?.error?.code ?? String(response.status),
    message: body?.error?.message ?? `The request failed (${response.status}).`,
  };
}

/** A write's outcome: done, or the API's refusal. */
async function decision(response: Response): Promise<ApprovalDecision> {
  if (!response.ok) return { ok: false, ...(await apiError(response)) };
  await response.body?.cancel();
  return { ok: true };
}

const peopleById = (members: readonly ApiMember[]) =>
  new Map(members.map((member) => [member.userId, member]));

/** A case as the list shows it; people give assignees their email and groups. */
function toCase(
  organizationId: string,
  item: ApiCaseSummary,
  people: ReadonlyMap<string, ApiMember>,
): Case {
  return {
    id: parseCaseId(item.id),
    agentId: parseAgentId(item.agent.slug),
    orgId: parseOrganizationId(organizationId),
    title: item.title || null,
    status: appStatus(item.status),
    awaiting: item.waitingOn ? [item.waitingOn.name] : [],
    assignees: item.assignees.map((assignee) => {
      const person = people.get(assignee.id);
      return {
        id: assignee.id,
        name: assignee.name,
        email: person?.email ?? "",
        groups: person?.groups.map((group) => group.name) ?? [],
      };
    }),
    externalId: null,
    costCents: Math.round(item.costUsd * 100),
    previewBranch:
      item.deployment.environment === "preview"
        ? (item.deployment.branch ?? "preview")
        : null,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
  };
}

/** One case as the list shows it, or null when the caller can't see it. */
export async function caseById(caseId: string): Promise<Case | null> {
  const { activeOrganizationId } = await server();
  const find = (environment: string) =>
    getJson<ApiCaseList>(
      `/cases?${new URLSearchParams({ q: caseId, environment, limit: "1" })}`,
    );
  const [organizationId, members, production, preview] = await Promise.all([
    activeOrganizationId(),
    getJson<ApiMember[]>("/members"),
    find("production"),
    find("preview"),
  ]);
  const item = [...production.items, ...preview.items].find(
    (candidate) => candidate.id === caseId,
  );
  return item ? toCase(organizationId, item, peopleById(members)) : null;
}

export const liveCase = createServerFn({ method: "GET" })
  .validator((caseId: string) => caseId)
  .handler(({ data: caseId }) => caseById(caseId));

type ApiRoom = Partial<Omit<CaseRoomState, "approvals" | "memories">> & {
  status: CaseRoomState["status"];
  approvals?: Omit<RoomApproval, "decidedByName">[];
};

type ApiMemory = Omit<RoomMemory, "decidedByName"> & {
  /** The deciding person's user id. */
  decidedBy: string | null;
};

/**
 * A field's options as the room lists them: the API sends an inline list as
 * `{ kind: "inline", items }` and a searched source as `{ kind: "source" }`,
 * whose options only the search returns.
 */
function inlineOptions(options: unknown): RoomOption[] | null {
  if (Array.isArray(options)) return options as RoomOption[];
  const meta = options as { kind?: string; items?: RoomOption[] } | null;
  return meta?.kind === "inline" ? (meta.items ?? []) : null;
}

/**
 * Fills what a queued case's room leaves out, adds the rules the agent
 * proposed on the case, and names who decided.
 */
async function roomOf(
  room: ApiRoom,
  apiMemories: ApiMemory[],
): Promise<CaseRoomState> {
  const approvals = room.approvals ?? [];
  const thread = room.thread ?? [];
  const people = peopleById(
    approvals.some((approval) => approval.decidedBy) ||
      apiMemories.some((m) => m.decidedBy) ||
      thread.some((message) => message.kind === "person")
      ? await getJson<ApiMember[]>("/members")
      : [],
  );
  return {
    status: room.status,
    run: room.run ?? 0,
    waitingOn: room.waitingOn ?? null,
    reason: room.reason ?? null,
    fields: (room.fields ?? []).map((field) => ({
      ...field,
      options: inlineOptions(field.options),
    })),
    checks: room.checks ?? [],
    answers: room.answers ?? null,
    thread: thread.map((message) =>
      message.kind === "person"
        ? {
            ...message,
            byName:
              people.get(message.by.replace(/^person:/, ""))?.name ?? null,
          }
        : message,
    ),
    approvals: approvals.map((approval) => ({
      ...approval,
      decidedByName: approval.decidedBy
        ? (people.get(approval.decidedBy.replace(/^person:/, ""))?.name ?? null)
        : null,
    })),
    memories: apiMemories.map((m) => ({
      id: m.id,
      text: m.text,
      reason: m.reason,
      status: m.status,
      proposedAt: m.proposedAt,
      decidedAt: m.decidedAt,
      decidedByName: m.decidedBy
        ? (people.get(m.decidedBy)?.name ?? null)
        : null,
    })),
  };
}

async function caseRoom(caseId: string): Promise<CaseRoomState> {
  const path = `/cases/${encodeURIComponent(caseId)}`;
  const [response, memories] = await Promise.all([
    send(`${path}/room`),
    getJson<{ memories: ApiMemory[] } | null>(`${path}/memories`, null),
  ]);
  const proposals = memories?.memories ?? [];
  if (response.status === 404) {
    await response.body?.cancel();
    return roomOf({ status: "queued" }, proposals);
  }
  if (!response.ok) throw new Error((await apiError(response)).message);
  return roomOf(await response.json(), proposals);
}

/**
 * The case room's work as JSON text: answers and payloads are any JSON, which
 * server functions can't type, so the room crosses as text.
 */
const caseRoomJson = createServerFn({ method: "GET" })
  .validator((caseId: string) => caseId)
  .handler(async ({ data: caseId }): Promise<string> =>
    JSON.stringify(await caseRoom(caseId)),
  );

/** The case room's work: fields, answers, checks, thread and approvals. */
export async function liveCaseRoom(caseId: string): Promise<CaseRoomState> {
  return JSON.parse(await caseRoomJson({ data: caseId })) as CaseRoomState;
}

const caseWorkJson = createServerFn({ method: "GET" })
  .validator((caseId: string) => caseId)
  .handler(async ({ data: caseId }): Promise<string> => {
    const [room, files] = await Promise.all([
      caseRoom(caseId),
      caseFiles(caseId),
    ]);
    return JSON.stringify({ room, files });
  });

/**
 * The room's work and the case's files in one call: what an open room reads
 * again on a `cases:<agent>` notice, its own writes' included.
 */
export async function liveCaseWork(
  caseId: string,
): Promise<{ room: CaseRoomState; files: CaseFile[] }> {
  return JSON.parse(await caseWorkJson({ data: caseId })) as {
    room: CaseRoomState;
    files: CaseFile[];
  };
}

/** Changes an answer: edit it, confirm it, or accept the agent's suggestion. */
export const liveAnswerWrite = createServerFn({ method: "POST" })
  .middleware([staleAfterWrite])
  .validator(
    (input: {
      caseId: string;
      kind: "edit" | "confirm" | "accept";
      path: string;
      version: number;
      value?: unknown;
    }) => input,
  )
  .handler(async ({ data }): Promise<WriteResult> => {
    const answers = `/cases/${encodeURIComponent(data.caseId)}/answers`;
    const response = await send(
      data.kind === "edit" ? answers : `${answers}/${data.kind}`,
      {
        method: data.kind === "edit" ? "PATCH" : "POST",
        body: JSON.stringify(
          data.kind === "edit"
            ? { path: data.path, version: data.version, value: data.value }
            : { path: data.path, version: data.version },
        ),
      },
    );
    if (response.ok) {
      const { result } = await response.json<{
        result: { result: "ok" | "suggested" | "unchanged"; stale?: string[] };
      }>();
      return { result: result.result, stale: result.stale ?? [] };
    }
    const error = await apiError(response);
    if (error.code === "version_conflict")
      return {
        result: "conflict",
        version: Number(/version ([0-9]+)/.exec(error.message)?.[1] ?? 0),
      };
    return { result: "refused", reason: error.message };
  });

/** Reruns or cancels the case. */
export const liveCaseCommand = createServerFn({ method: "POST" })
  .middleware([staleAfterWrite])
  .validator((input: { caseId: string; command: "rerun" | "cancel" }) => input)
  .handler(async ({ data }) => {
    const response = await send(
      `/cases/${encodeURIComponent(data.caseId)}/${data.command}`,
      { method: "POST" },
    );
    if (!response.ok) throw new Error((await apiError(response)).message);
    await response.body?.cancel();
    return null;
  });

/**
 * Completes a waiting case as a person. The API refuses with 409 when the case
 * is not waiting or its checks fail; refusals come back as data so the Review
 * tab shows the message beside the button.
 */
export const liveCompleteCase = createServerFn({ method: "POST" })
  .middleware([staleAfterWrite])
  .validator((caseId: string) => caseId)
  .handler(async ({ data: caseId }): Promise<ApprovalDecision> => {
    const response = await send(
      `/cases/${encodeURIComponent(caseId)}/complete`,
      { method: "POST" },
    );
    return decision(response);
  });

/**
 * Accepts or dismisses a rule the agent proposed. Refusals come back as data
 * so the Review tab shows them beside the rule.
 */
export const liveMemoryDecision = createServerFn({ method: "POST" })
  .middleware([staleAfterWrite])
  .validator(
    (input: {
      caseId: string;
      memoryId: string;
      decision: "accept" | "dismiss";
    }) => input,
  )
  .handler(async ({ data }): Promise<ApprovalDecision> => {
    const response = await send(
      `/cases/${encodeURIComponent(data.caseId)}/memories/${encodeURIComponent(data.memoryId)}/${data.decision}`,
      { method: "POST" },
    );
    return decision(response);
  });

/** Posts to the case thread. Refusals come back as data for the composer. */
export const livePostMessage = createServerFn({ method: "POST" })
  .middleware([staleAfterWrite])
  .validator((input: { caseId: string; text: string }) => input)
  .handler(async ({ data }): Promise<ApprovalDecision> => {
    const response = await send(
      `/cases/${encodeURIComponent(data.caseId)}/messages`,
      { method: "POST", body: JSON.stringify({ text: data.text }) },
    );
    return decision(response);
  });

/**
 * Approves, with an optional note, or rejects, with a reason. Refusals come
 * back as data so the room shows them beside the approval.
 */
export const liveApprovalDecision = createServerFn({ method: "POST" })
  .middleware([staleAfterWrite])
  .validator(
    (input: {
      caseId: string;
      approvalId: string;
      decision: "approve" | "reject";
      text: string;
    }) => input,
  )
  .handler(async ({ data }): Promise<ApprovalDecision> => {
    const text = data.text.trim();
    const response = await send(
      `/cases/${encodeURIComponent(data.caseId)}/approvals/${encodeURIComponent(data.approvalId)}/${data.decision}`,
      {
        method: "POST",
        body: JSON.stringify(
          data.decision === "reject"
            ? { reason: text }
            : text
              ? { note: text }
              : {},
        ),
      },
    );
    return decision(response);
  });

type ApiOrgMember = ApiMember & { role: "owner" | "admin" | "member" };
type ApiOrgGroup = ApiGroup & { isDevelopers: boolean };
type ApiAgentRef = { id: string; slug: string; archived: boolean };
type ApiGrant = {
  agentSlug: string;
  groupId: string;
  access: "operator" | "viewer";
};

/**
 * What the signed-in person may do to cases, by the API's access rules:
 * Owners and Admins assign and start any agent's cases, and Developers or an
 * operator group's members start an agent's cases.
 */
export type CaseAccess = {
  readonly canAssign: boolean;
  /** Slugs of the agents whose cases the person may start. */
  readonly startAgents: readonly string[];
};

/**
 * Case access before it meets the agents: the slugs of the agents whose cases
 * the person may start, or "all" for every agent that isn't archived.
 */
export type CaseRights = {
  readonly canAssign: boolean;
  readonly operates: "all" | readonly string[];
};

/** The agents, by slug, whose cases the person may start. */
export const startableAgents = (
  rights: CaseRights,
  openSlugs: readonly string[],
): readonly string[] =>
  rights.operates === "all"
    ? openSlugs
    : openSlugs.filter((slug) => rights.operates.includes(slug));

async function caseRights(): Promise<CaseRights> {
  const { authSession } = await server();
  const [session, members, groups] = await Promise.all([
    authSession(),
    getJson<ApiOrgMember[]>("/members"),
    getJson<ApiOrgGroup[]>("/groups"),
  ]);
  const me = members.find((member) => member.userId === session?.user.id);
  if (!me) return { canAssign: false, operates: [] };
  const canAssign = me.role === "owner" || me.role === "admin";
  const mine = new Set(me.groups.map((group) => group.id));
  if (
    canAssign ||
    groups.some((group) => group.isDevelopers && mine.has(group.id))
  )
    return { canAssign, operates: "all" };
  const grants = (
    await Promise.all(
      [...mine].map((id) =>
        getJson<{ grants: ApiGrant[] }>(`/groups/${encodeURIComponent(id)}`),
      ),
    )
  ).flatMap((detail) => detail.grants);
  return {
    canAssign,
    operates: grants
      .filter((grant) => grant.access === "operator")
      .map((grant) => grant.agentSlug),
  };
}

async function caseAccess(): Promise<CaseAccess> {
  const [rights, agents] = await Promise.all([
    caseRights(),
    getJson<ApiAgentRef[]>("/agents"),
  ]);
  return {
    canAssign: rights.canAssign,
    startAgents: startableAgents(
      rights,
      agents.filter((agent) => !agent.archived).map((agent) => agent.slug),
    ),
  };
}

export const liveCaseAccess = createServerFn({ method: "GET" }).handler(() =>
  caseAccess(),
);

/** Case access without the agents, for pages that hold them as synced rows. */
export const liveCaseRights = createServerFn({ method: "GET" }).handler(() =>
  caseRights(),
);

/** Someone a case can be assigned to. */
export type AssigneeCandidate = {
  readonly id: string;
  readonly name: string;
  readonly email: string;
};

/**
 * The people who can see the agent's cases, the API's rule for assignees:
 * Owners and Admins, Developers, and members of a group with access to it.
 */
export const liveAssigneeCandidates = createServerFn({ method: "GET" })
  .validator((agentSlug: string) => agentSlug)
  .handler(async ({ data: agentSlug }): Promise<AssigneeCandidate[]> => {
    const agent = await getJson<ApiAgentRef>(
      `/agents/${encodeURIComponent(agentSlug)}`,
    );
    const [grants, groups, members] = await Promise.all([
      getJson<ApiGrant[]>(`/agents/${encodeURIComponent(agent.id)}/grants`),
      getJson<ApiOrgGroup[]>("/groups"),
      getJson<ApiOrgMember[]>("/members"),
    ]);
    const access = new Set([
      ...grants.map((grant) => grant.groupId),
      ...groups.filter((group) => group.isDevelopers).map((group) => group.id),
    ]);
    return members
      .filter(
        (member) =>
          member.role === "owner" ||
          member.role === "admin" ||
          member.groups.some((group) => access.has(group.id)),
      )
      .map((member) => ({
        id: member.userId,
        name: member.name,
        email: member.email,
      }));
  });

/** Replaces a case's assignees. Refusals come back as data. */
export const liveSetAssignees = createServerFn({ method: "POST" })
  .middleware([staleAfterWrite])
  .validator((input: { caseId: string; userIds: string[] }) => input)
  .handler(async ({ data }): Promise<ApprovalDecision> => {
    const response = await send(
      `/cases/${encodeURIComponent(data.caseId)}/assignees`,
      { method: "PUT", body: JSON.stringify({ userIds: data.userIds }) },
    );
    return decision(response);
  });

/** Stores one file to start a case with; the form carries it as "file". */
export const liveUploadFile = createServerFn({ method: "POST" })
  .middleware([staleAfterWrite])
  .validator((form: FormData) => {
    if (!(form instanceof FormData) || !(form.get("file") instanceof File))
      throw new Error("Send the file as a form.");
    return form;
  })
  .handler(async ({ data: form }): Promise<string> => {
    const response = await send("/files", { method: "POST", body: form });
    if (!response.ok) throw new Error((await apiError(response)).message);
    return (await response.json<{ id: string }>()).id;
  });

/** A file attached to a case; its bytes come from the download route. */
export type CaseFile = {
  readonly id: string;
  readonly name: string;
  readonly contentType: string;
  readonly size: number;
  readonly createdAt: string;
};

/** The case's files, oldest first. */
async function caseFiles(caseId: string): Promise<CaseFile[]> {
  const response = await send(`/cases/${encodeURIComponent(caseId)}/files`);
  if (!response.ok) throw new Error((await apiError(response)).message);
  return (await response.json<{ files: CaseFile[] }>()).files;
}

export const liveCaseFiles = createServerFn({ method: "GET" })
  .validator((caseId: string) => caseId)
  .handler(({ data: caseId }) => caseFiles(caseId));

/**
 * Attaches uploaded files to the case. Refusals (a cancelled case, files that
 * already belong to a case) come back as data for the Input tab.
 */
export const liveAttachFiles = createServerFn({ method: "POST" })
  .middleware([staleAfterWrite])
  .validator((input: { caseId: string; files: string[] }) => input)
  .handler(async ({ data }): Promise<ApprovalDecision> => {
    const response = await send(
      `/cases/${encodeURIComponent(data.caseId)}/files`,
      { method: "POST", body: JSON.stringify({ files: data.files }) },
    );
    return decision(response);
  });

/**
 * Starts a case by hand. The key makes a retried submit start one case, not
 * two; each submit sends a fresh one.
 */
export const liveStartCase = createServerFn({ method: "POST" })
  .middleware([staleAfterWrite])
  .validator(
    (input: {
      agent: string;
      text: string;
      files: string[];
      idempotencyKey: string;
    }) => input,
  )
  .handler(async ({ data }): Promise<string> => {
    const response = await send("/cases", {
      method: "POST",
      headers: { "idempotency-key": data.idempotencyKey },
      body: JSON.stringify({
        agent: data.agent,
        ...(data.text && { text: data.text }),
        files: data.files,
      }),
    });
    if (!response.ok) throw new Error((await apiError(response)).message);
    return (await response.json<{ id: string }>()).id;
  });

/** A page of a field's options, searched across its full list. */
export type OptionPage = {
  readonly items: readonly RoomOption[];
  /** Every option the search matches, when the agent's code counts them. */
  readonly total: number | null;
  /** Whether more options match than the page holds. */
  readonly more: boolean;
};

export const OPTION_PAGE_SIZE = 50;

export const liveSearchOptions = createServerFn({ method: "POST" })
  .validator((input: { caseId: string; path: string; query: string }) => input)
  .handler(async ({ data }): Promise<OptionPage> => {
    const response = await send(
      `/cases/${encodeURIComponent(data.caseId)}/options`,
      {
        method: "POST",
        body: JSON.stringify({
          path: data.path,
          ...(data.query && { query: data.query }),
          limit: OPTION_PAGE_SIZE,
        }),
      },
    );
    if (!response.ok) throw new Error((await apiError(response)).message);
    const page = await response.json<{
      items: RoomOption[];
      cursor?: string;
      total?: number;
    }>();
    return {
      items: page.items.map(({ id, label, description }) => ({
        id,
        label,
        ...(description && { description }),
      })),
      total: page.total ?? null,
      more: page.cursor !== undefined,
    };
  });

/**
 * What the case room paints first. The case comes from live sync, and its
 * work (liveCaseRoom) streams in after: it reads the case's runtime.
 */
export type LiveCaseRoomPage = {
  readonly agent: OrgAgentDetail | null;
  readonly access: CaseAccess;
  readonly files: CaseFile[];
};

export const liveCaseRoomPage = createServerFn({ method: "GET" })
  .validator((input: { agent: string; caseId: string }) => input)
  .handler(async ({ data }): Promise<LiveCaseRoomPage> => {
    const [agent, access, files] = await Promise.all([
      orgAgent(data.agent),
      caseAccess(),
      caseFiles(data.caseId),
    ]);
    return { agent, access, files };
  });

/**
 * Who synced cases name by id: the organization's groups, and its members
 * with their groups, for assignee names and the Awaiting filter.
 */
/**
 * The frames a new sync socket would get first, so the page renders with
 * the rows (design doc 11, Seeding): only `need`, what this page shows; the
 * socket brings the other entities the tab keeps after paint. Null when what
 * it needs is too much to carry, or when the sync object can't answer: the
 * socket brings it then. In the browser, when seed trim is on, loaders that
 * ask together share one request for every entity any of them needs. Off,
 * each caller reads its own seed, as before.
 */
export const liveSyncSeed = async ({
  data: need,
}: {
  data: readonly SyncEntity[];
}): Promise<ServerMessage[] | null> => {
  if (typeof window === "undefined" || !(await seedTrim()))
    return fetchSyncSeed(need);
  if (
    seedBatch &&
    (!seedBatch.sent || need.every((e) => seedBatch!.need.has(e)))
  ) {
    for (const entity of need) seedBatch.need.add(entity);
    return seedBatch.frames;
  }
  const batch: SeedBatch = {
    need: new Set(need),
    sent: false,
    frames: new Promise((resolve) => setTimeout(resolve))
      .then(() => {
        batch.sent = true;
        return fetchSyncSeed([...batch.need]);
      })
      .finally(() => {
        if (seedBatch === batch) seedBatch = null;
      }),
  };
  seedBatch = batch;
  return batch.frames;
};

type SeedBatch = {
  readonly need: Set<SyncEntity>;
  sent: boolean;
  readonly frames: Promise<ServerMessage[] | null>;
};

// The browser's seed request still open to more entities, or in flight.
let seedBatch: SeedBatch | null = null;

const fetchSyncSeed = async (need: readonly SyncEntity[]) =>
  JSON.parse(await syncSeedText({ data: need })) as ServerMessage[] | null;

// As JSON text, since an approval's payload is any JSON.
const syncSeedText = createServerFn({ method: "GET" })
  .validator((need: readonly SyncEntity[]) => need)
  .handler(async ({ data: need }): Promise<string> => {
    const { activeOrgRequest } = await server();
    // Read the flag here. seedParallel() would call another server function,
    // which from inside this one does not run, and the catch then sends no
    // header. The header lands on this response, so a measurement can see it.
    const { seedParallelOn } = await import("../../server/flags.server");
    const parallel = await seedParallelOn().catch(() => false);
    const response = await activeOrgRequest(
      `/sync/seed?entities=${SYNC_ENTITIES.join(",")}&need=${need.join(",")}`,
      parallel ? { headers: { "x-seed-parallel": "on" } } : {},
    ).catch(() => null);
    const parsed: unknown = response?.ok
      ? await response.json()
      : { frames: null };
    const frames =
      parsed !== null && typeof parsed === "object" && "frames" in parsed
        ? parsed.frames
        : null;
    return JSON.stringify(frames);
  });

/**
 * A case list's reads in one API call: the first sync frames for `need`
 * (none when the tab holds current rows), the person's case rights, the
 * people and groups cases name, and with `agent`, that agent and its
 * production deployment (null when there's no such agent).
 */
export const liveCasesPage = async ({
  data: { need, agent },
}: {
  data: { need: readonly SyncEntity[]; agent: string | null };
}) =>
  JSON.parse(
    await syncPageText({
      data: { need, extras: ["rights", "directory"], agent },
    }),
  ) as {
    frames: ServerMessage[] | null;
    rights: CaseRights;
    directory: Awaited<ReturnType<typeof liveCaseDirectory>>;
    agent?: (ApiAgent & { production: ApiDeployment | null }) | null;
  };

/**
 * The agents list's reads in one API call: the first sync frames for
 * `need` (none when the tab holds current rows) and the person's case rights.
 */
export const liveAgentsPage = async ({
  data: need,
}: {
  data: readonly SyncEntity[];
}) =>
  JSON.parse(
    await syncPageText({ data: { need, extras: ["rights"], agent: null } }),
  ) as { frames: ServerMessage[] | null; rights: CaseRights };

/**
 * The inbox's reads in one API call: the first sync frames for `need` (none
 * when the tab holds current rows) and the people and groups cases name.
 */
export const liveInboxPage = async ({
  data: need,
}: {
  data: readonly SyncEntity[];
}) =>
  JSON.parse(
    await syncPageText({ data: { need, extras: ["directory"], agent: null } }),
  ) as {
    frames: ServerMessage[] | null;
    directory: Awaited<ReturnType<typeof liveCaseDirectory>>;
  };

type SyncPageInput = {
  need: readonly SyncEntity[];
  extras: readonly ("access" | "rights" | "directory")[];
  agent: string | null;
};

// A synced page's seed with its other reads (design doc 11, Seeding), as
// JSON text, since an approval's payload is any JSON.
const syncPageText = createServerFn({ method: "GET" })
  .validator((input: SyncPageInput) => input)
  .handler(async ({ data: { need, extras, agent } }): Promise<string> => {
    const { activeOrgRequest } = await server();
    const { seedParallelOn } = await import("../../server/flags.server");
    const parallel = await seedParallelOn().catch(() => false);
    const response = await activeOrgRequest(
      `/sync/seed?entities=${SYNC_ENTITIES.join(",")}&need=${need.join(",")}&with=${extras.join(",")}${agent === null ? "" : `&agent=${encodeURIComponent(agent)}`}`,
      parallel ? { headers: { "x-seed-parallel": "on" } } : {},
    );
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`GET /sync/seed: ${response.status}`);
    }
    return response.text();
  });

export const liveCaseDirectory = createServerFn({ method: "GET" }).handler(
  async () => {
    const [groups, members] = await Promise.all([
      getJson<ApiGroup[]>("/groups"),
      getJson<ApiMember[]>("/members"),
    ]);
    return {
      groups: groups.map(({ id, slug, name }) => ({ id, slug, name })),
      members: members.map(({ userId, name, email, groups: g }) => ({
        userId,
        name,
        email,
        groups: g.map(({ id, slug, name: groupName }) => ({
          id,
          slug,
          name: groupName,
        })),
      })),
    };
  },
);
