// The wire protocol of live sync (docs/design/11-live-sync.md). One
// WebSocket per browser tab and organization, JSON text frames.
//
// The organization's sync Durable Object holds a projection of synced rows,
// each stamped with the organization's change version from Postgres. A
// connection's cursor is the newest version it has been sent. Every frame
// that moves the cursor names the cursor it continues from, so a client that
// sees `from` differ from its own cursor knows it missed a frame and asks
// again with `hello`.

/** A case as the case list shows it. Ids only for people and groups. */
export type SyncCase = {
  readonly id: string;
  readonly agentId: string;
  readonly agentSlug: string;
  readonly environment: "production" | "preview";
  /** The preview deployment's branch; null in production. */
  readonly branch: string | null;
  readonly status:
    | "queued"
    | "running"
    | "waiting"
    | "halted"
    | "completed"
    | "failed"
    | "cancelled";
  readonly haltReason: "credit_exhausted" | "spending_limit_reached" | null;
  readonly waitingOnGroupId: string | null;
  readonly assigneeIds: readonly string[];
  readonly source: "api" | "app" | "mcp" | "schedule";
  readonly title: string | null;
  readonly costMicroUsd: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly completedAt: string | null;
};

/** An agent's production deployment, as its page header shows it. */
export type SyncDeployment = {
  readonly id: string;
  readonly status: "ready" | "waiting" | "failed" | "building";
  readonly model: string;
  readonly reasoning: string;
  readonly branch: string | null;
  readonly commit: string | null;
  readonly source: "cli" | "github";
  readonly createdAt: string;
};

/**
 * An agent as the agents list and its page header show it. Sent to
 * connections that may see the agent's cases (access.ts), like its cases.
 */
export type SyncAgent = {
  readonly id: string;
  readonly slug: string;
  readonly productionBranch: string;
  readonly archived: boolean;
  /** The production deployment promoted most recently; null: never deployed. */
  readonly production: SyncDeployment | null;
};

/**
 * One item of a person's inbox (design doc 06), keyed by the item key read
 * marks take. Sent only to that person's connections, and only when they may
 * see the case's agent. Groups by id, like cases.
 */
export type SyncInboxItem = {
  /** "waiting:<caseId>:<since>", "mention:<id>", "assigned:<caseId>:<at>", "approval:<id>", "guardrail:<id>", "memory:<id>" or "review:<caseId>:<since>". */
  readonly id: string;
  readonly kind:
    | "waiting"
    | "mention"
    | "assigned"
    | "approval"
    | "guardrail"
    | "memory"
    | "review";
  readonly at: string;
  readonly read: boolean;
  /** Null for guardrail requests. */
  readonly case: {
    readonly id: string;
    readonly agentId: string;
    readonly agentSlug: string;
    readonly title: string | null;
    readonly status: SyncCase["status"];
  } | null;
  /** The group waited on or mentioned, or named to approve. */
  readonly groupId: string | null;
  /** A mention's message, or a proposed memory rule's text. */
  readonly message: string | null;
  readonly approval: {
    readonly id: string;
    readonly level: "tool" | "field" | "completion";
    /** The tool name or field path; empty for completion. */
    readonly target: string;
    readonly payload: unknown;
    readonly reason: string | null;
  } | null;
  readonly guardrail: {
    readonly id: string;
    /** Null when the request covers every agent. */
    readonly agentId: string | null;
    readonly agentSlug: string | null;
    readonly change:
      | { readonly kind: "network"; readonly hosts: readonly string[] }
      | { readonly kind: "secret"; readonly secret: string }
      | { readonly kind: "mcp"; readonly server: string }
      | { readonly kind: "spending_limit"; readonly limitUsd: number | null }
      | {
          readonly kind: "sandbox_size";
          readonly size: "small" | "medium" | "large";
        };
    readonly reason: string | null;
    readonly requestedBy: { readonly type: string; readonly id: string };
  } | null;
  /** Paths of visible fields waiting for a person's review. */
  readonly review: { readonly fields: readonly string[] } | null;
};

/** The synced tables and their row shapes. */
export type SyncEntities = {
  readonly case: SyncCase;
  readonly agent: SyncAgent;
  readonly inbox: SyncInboxItem;
};
export type SyncEntity = keyof SyncEntities;

/** Every entity, in the order a snapshot sends them. */
export const SYNC_ENTITIES = [
  "case",
  "agent",
  "inbox",
] as const satisfies readonly SyncEntity[];

export type SyncRow = {
  [E in SyncEntity]: {
    readonly entity: E;
    readonly id: string;
    /** The change version this row's data is as of. */
    readonly v: number;
    readonly data: SyncEntities[E];
  };
}[SyncEntity];

export type SyncDelete = { readonly entity: SyncEntity; readonly id: string };

/**
 * Areas whose change notices name one agent, as `<area>:<agentId>`. Only
 * connections that may see the agent's cases get them.
 */
export const AGENT_AREAS = [
  "agents",
  "cases",
  "deployments",
  "evaluations",
  "memories",
  "training",
] as const;
export type AgentArea = (typeof AGENT_AREAS)[number];

/**
 * Settings pages, as `settings:<area>`. Only roles that may open the page
 * get their notices.
 */
export const SETTINGS_AREAS = [
  "organization",
  "members",
  "groups",
  "defaults",
  "guardrails",
  "network",
  "sandboxes",
  "models",
  "secrets",
  "api-keys",
  "webhooks",
  "integrations",
  "github",
  "opentelemetry",
  "audit-logs",
  "sso",
  "directory-sync",
  "retention",
  "license",
  "billing",
] as const;
export type SettingsArea = (typeof SETTINGS_AREAS)[number];

/**
 * What changed, coarsely: never row data, names, emails, secrets or tokens.
 * `directory`: people, groups or who may see what.
 */
export type ChangeKind =
  "directory" | `${AgentArea}:${string}` | `settings:${SettingsArea}`;

/**
 * Sent with a write by the browser tab that made it: a random id per tab,
 * which names the tab and nothing else. The notice for that write carries it
 * back as `origin`, so the tab that already refreshed from the write's
 * response can skip it.
 */
export const WRITE_ORIGIN_HEADER = "x-preprocess-origin";

/** Up to 64 letters, digits, `-` or `_`; anything else is ignored. */
export const writeOrigin = (value: string | null | undefined) =>
  value && /^[\w-]{1,64}$/.test(value) ? value : undefined;

/**
 * On a successful write's response: the kinds its notice announces, separated
 * by spaces, so the writer refreshes them at once.
 */
export const CHANGED_HEADER = "x-preprocess-changed";

/** The kinds a write's response names in `CHANGED_HEADER`. */
export const changedKinds = (value: string | null | undefined) =>
  (value?.split(" ").filter(Boolean) ?? []) as ChangeKind[];

export type ClientMessage =
  /**
   * Start, or start again after a gap. With the epoch and cursor the client
   * holds, the server sends what changed after the cursor; with another
   * epoch (or none), or a cursor older than what the server still knows
   * about deletes, it resets the client and sends a full snapshot.
   */
  {
    readonly t: "hello";
    readonly epoch: string | null;
    readonly cursor: number;
    /** The access token of the visibility the client's rows were sent under. */
    readonly access: string | null;
    /**
     * The entities the client keeps. Omitted: `case` only, as clients
     * before agents and the inbox were synced.
     */
    readonly entities?: readonly SyncEntity[];
    /**
     * Of `entities`, those the client holds none of: its page's seed carried
     * only what the page showed. The server continues the others from the
     * cursor and sends these whole. Omitted: none.
     */
    readonly missing?: readonly SyncEntity[];
  };

export type ServerMessage =
  /** Drop every row: a snapshot of the new epoch follows. */
  | { readonly t: "reset"; readonly epoch: string }
  /**
   * Snapshot rows after a reset, or catch-up rows and deletes after a hello
   * the server could continue, in chunks, before `ready`.
   */
  | {
      readonly t: "rows";
      readonly rows: readonly SyncRow[];
      readonly deletes?: readonly SyncDelete[];
    }
  /** The snapshot or catch-up is complete up to `cursor`. */
  | {
      readonly t: "ready";
      readonly epoch: string;
      readonly cursor: number;
      readonly access: string;
      /**
       * The entities the frames before carried, when a page's seed carried
       * only some of what the tab keeps. Omitted: every one the hello named.
       */
      readonly entities?: readonly SyncEntity[];
      /**
       * On a seed: the person's unread inbox items, of agents they may see,
       * when their stored inbox is current. Omitted otherwise.
       */
      readonly unread?: number;
    }
  /**
   * Rows that changed in (from, to], and rows the connection may no longer
   * see. A change of what the person may see keeps the cursor: from === to.
   */
  | {
      readonly t: "changes";
      readonly from: number;
      readonly to: number;
      readonly upserts: readonly SyncRow[];
      readonly deletes: readonly SyncDelete[];
      /** With from === to: the connection's new access token. */
      readonly access?: string;
    }
  /**
   * Data that isn't synced row by row changed: refetch what shows it.
   * Postgres stays the source of truth; a lost notice only delays a refresh.
   * `origin`: the `WRITE_ORIGIN_HEADER` of the one write every kind here came
   * from, sent only to that writer's own connections. A notice that merges
   * several writes, or one sent without a write, has none, so a client skips
   * only what its own write already refreshed.
   */
  | {
      readonly t: "changed";
      readonly kinds: readonly ChangeKind[];
      readonly origin?: string;
    }
  /**
   * Servers before change notices sent this for `changed {kinds:
   * ["directory"]}`. Clients accept it until every server sends `changed`.
   */
  | { readonly t: "directory" };

/** Close codes. 4401 and 4403 mean: reconnect only after reauthenticating. */
export const CLOSE = {
  /** The session ended or the person left the organization. */
  unauthorized: 4401,
  /** What the person may see could not be worked out. Fail closed. */
  accessUnknown: 4403,
  /** The projection is being rebuilt; reconnect. */
  rebuilding: 4409,
} as const;

/** Rows per snapshot frame, under the 1 MiB WebSocket message limit. */
export const SNAPSHOT_CHUNK = 500;
