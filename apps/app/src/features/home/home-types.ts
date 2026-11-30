// Home's data (PRE-178), as the page takes it, and the server's part of it
// (GET /v1/orgs/{org}/home?omit=synced). The rest is worked out from synced
// rows in home-rows.ts.

export const SETUP_CARDS = [
  "deploy-first-agent",
  "invite-team",
  "create-group",
  "add-payment-method",
  "set-up-sso",
  "install-cli",
  "deploy-template",
  "run-test-case",
  "connect-mcp",
  "link-repository",
  "open-first-case",
] as const;
export type SetupCard = (typeof SETUP_CARDS)[number];

export type BrokenCard =
  | "fix-failed-deploy"
  | "reconnect-mcp"
  | "add-missing-secret"
  | "review-failed-cases"
  | "review-eval-regression"
  | "fix-directory-sync"
  | "renew-license"
  | "review-invitations";

export type ApiHomeCard = {
  readonly id: string;
  readonly card: SetupCard | BrokenCard;
  readonly kind: "setup" | "broken";
  readonly agent: { readonly id: string; readonly slug: string } | null;
  readonly name: string | null;
  readonly count: number | null;
  readonly at: string | null;
  /** The failed deployment, on fix-failed-deploy. */
  readonly deploy: {
    readonly commit: string | null;
    readonly branch: string | null;
    readonly by: string | null;
    readonly at: string;
    readonly log: readonly string[];
  } | null;
};

export type DeploymentStatus = "ready" | "waiting" | "failed" | "building";

export type HomeData = {
  readonly roles: {
    readonly owner: boolean;
    readonly admin: boolean;
    readonly developer: boolean;
    readonly operator: boolean;
    readonly viewer: boolean;
  };
  readonly cards: readonly ApiHomeCard[];
  readonly dismissed: readonly SetupCard[];
  readonly agents: {
    readonly total: number;
    readonly items: readonly {
      readonly slug: string;
      readonly status: DeploymentStatus;
      readonly live: boolean;
      /** Cases started in each of the last 24 hours. */
      readonly hours: readonly number[];
    }[];
  } | null;
  readonly cases: {
    readonly items: readonly {
      readonly id: string;
      readonly agent: { readonly id: string; readonly slug: string };
      readonly title: string | null;
      readonly status: string;
      readonly updatedAt: string;
    }[];
  } | null;
  /** Some agent's production deployment serves cases. */
  readonly deployed: boolean;
  /** Case counts across the agents the person can see, the last 24 hours. */
  readonly today: {
    readonly running: number;
    readonly waiting: number;
    readonly done: number;
    readonly failed: number;
    readonly deploys: number | null;
  } | null;
  readonly activity: {
    readonly since: string;
    readonly hours: readonly {
      readonly started: number;
      readonly done: number;
      readonly failed: number;
    }[];
  } | null;
  readonly members: {
    readonly count: number;
    readonly groups: number;
    readonly seats: { readonly used: number; readonly limit: number | null };
    /** The plan includes single sign-on. */
    readonly sso: boolean;
    readonly people: readonly {
      readonly id: string;
      readonly name: string;
      readonly image: string | null;
    }[];
  } | null;
  /** First-run setup; Developers, Owners and Admins. */
  readonly setup: HomeSetup | null;
};

export type HomeSetup = {
  /** Show first-run setup instead of the usual Home. */
  readonly active: boolean;
  /** The first agent to serve production. */
  readonly agent: { readonly id: string; readonly slug: string } | null;
  readonly firstCase: { readonly id: string } | null;
  readonly invited: number;
  readonly group: string | null;
  readonly sso: string | null;
  /** The person's email once they signed in with preprocess login. */
  readonly cli: string | null;
  /** The person's setup steps in order, payment included when it applies. */
  readonly steps: readonly SetupStepKey[];
};

export type SetupStepKey =
  "deploy" | "invite" | "payment" | "group" | "sso" | "cli" | "case";

/**
 * GET /home?omit=synced: Home less what live sync rows give. `cases`,
 * `today` and `activity` are null and agents' hours empty; `deploys` is
 * today's deploy count, and `groups` names the groups inbox items wait on.
 */
export type HomeBase = HomeData & {
  readonly deploys: number | null;
  readonly groups?: readonly {
    readonly id: string;
    readonly slug: string;
    readonly name: string;
  }[];
};
