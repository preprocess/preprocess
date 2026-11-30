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

/** The synced tables and their row shapes. */
export type SyncEntities = { readonly case: SyncCase };
export type SyncEntity = keyof SyncEntities;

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
   */
  | { readonly t: "changed"; readonly kinds: readonly ChangeKind[] }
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
