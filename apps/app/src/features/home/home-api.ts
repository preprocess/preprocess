import { createServerFn, createServerOnlyFn } from "@tanstack/react-start";

import type { ServerMessage } from "@preprocess/sync/protocol";

import { currentScenario } from "../../scenarios/current-scenario";
import { liveCaseDirectory } from "../agent-cases/case-api";
import type { CaseDirectory } from "../agent-cases/live-cases";
import { orgApi } from "../auth/client";
import type { InboxItem } from "../inbox/notification";
import type { HomeBase, HomeData, SetupCard } from "./home-types";

export {
  SETUP_CARDS,
  type ApiHomeCard,
  type BrokenCard,
  type DeploymentStatus,
  type HomeBase,
  type HomeData,
  type HomeSetup,
  type SetupCard,
  type SetupStepKey,
} from "./home-types";

// The home page's data (PRE-178). Live, what live sync rows don't carry
// (roles, cards, dismissals, deployments, members) is
// GET /v1/orgs/{org}/home?omit=synced, held in a query that change notices
// refresh, and the rest is worked out from the tab's synced cases, agents
// and inbox (live-home.ts). In development every "home" scenario but "live"
// is a seeded persona.

export type HomeLoad = {
  readonly home: HomeData;
  /** What waits on the person, oldest first. */
  readonly waiting: readonly InboxItem[];
};

/** What Home's loader hands the page when it is live. */
export type LiveHomePage = {
  readonly base: HomeBase;
  /** The first sync frames; null when the tab already holds its rows. */
  readonly seed: readonly ServerMessage[] | null;
  /** The groups inbox items name. */
  readonly directory: CaseDirectory;
  /** When the loader ran, so the server render and hydration agree. */
  readonly now: number;
};

export const caseDirectoryQuery = (organizationId: string) => ({
  queryKey: ["case-directory", organizationId],
  queryFn: () => liveCaseDirectory(),
  staleTime: Number.POSITIVE_INFINITY,
  meta: { notices: ["directory"] as const },
});

/**
 * What Home's seed asks for: each renders on first paint. Cases give the
 * counts, previews and chart; agents the first-agent card and whether an
 * Operator or Viewer sees counts; the inbox the waiting count and items.
 */
export const HOME_SYNCED = ["case", "agent", "inbox"] as const;

const server = createServerOnlyFn(() => import("../../server/api.server"));

export const liveHomeBase = createServerFn({ method: "GET" }).handler(
  async () => {
    const { activeOrgJson } = await server();
    return activeOrgJson<HomeBase>("/home?omit=synced");
  },
);

/**
 * Home's server part. Change notices refresh it, so a visit reuses it: the
 * kinds below cover every card and count it holds that a person can hear.
 */
export const homeBaseQuery = (organizationId: string) => ({
  queryKey: ["home", organizationId],
  queryFn: () => liveHomeBase(),
  staleTime: Number.POSITIVE_INFINITY,
  meta: {
    notices: [
      "directory",
      "agents",
      "deployments",
      "evaluations",
      "settings:members",
      "settings:groups",
      "settings:integrations",
      "settings:github",
      "settings:sso",
      "settings:directory-sync",
      "settings:license",
      "settings:billing",
    ] as const,
  },
});

/** People who only work cases start in the Inbox. */
export const landsOnInbox = ({ roles }: HomeData) =>
  roles.operator && !roles.owner && !roles.admin && !roles.developer;

export function dismissHomeCard(
  organizationId: string,
  card: SetupCard | "setup-done",
) {
  if (currentScenario().home !== "live") return Promise.resolve();
  return orgApi(organizationId, `/home/dismissed/${card}`, { method: "PUT" });
}
