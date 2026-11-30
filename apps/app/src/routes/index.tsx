import { createFileRoute, redirect } from "@tanstack/react-router";

import { liveSyncSeed } from "../features/agent-cases/case-api";
import { safeRedirect } from "../features/auth/safe-redirect";
import {
  HOME_SYNCED,
  homeBaseQuery,
  landsOnInbox,
  liveHomeBase,
  type LiveHomePage,
} from "../features/home/home-api";
import { HomePage } from "../features/home/home-page";
import { HomeSkeleton } from "../features/home/home-skeleton";
import { useLiveHome } from "../features/home/live-home";
import { activeOrganization } from "../lib/active-organization";
import { queryClient } from "../lib/query-client";
import { openSyncConnection } from "../lib/sync/connection";
import { currentScenario } from "../scenarios/current-scenario";
import { Route as RootRoute } from "./__root";

// Home (PRE-178). An explicit ?redirect wins; people who only work cases
// arrive in the Inbox, with Home one click away in the sidebar. Live, the
// page reads the tab's synced rows and Home's server part from the query
// cache, so a visit with both held makes no request (live-home.ts).
export const Route = createFileRoute("/")({
  // The skeleton shares Home's hero and orbit, so it loads with the page
  // rather than with every route's first request.
  codeSplitGroupings: [["component", "pendingComponent"]],
  validateSearch: (search: Record<string, unknown>): { redirect?: string } =>
    typeof search.redirect === "string" ? { redirect: search.redirect } : {},
  loaderDeps: ({ search }) => ({ redirect: search.redirect }),
  loader: async ({ deps }) => {
    const next = safeRedirect(deps.redirect);
    if (next !== "/") throw redirect({ href: next });
    const state = currentScenario().home;
    // The "loading" scenario shows the skeleton that client navigations show
    // while home loads.
    if (state === "loading") return { seeded: null, live: null };
    if (state !== "live") {
      const { seededHome } = await import("../features/home/home-seed");
      const seeded = seededHome(state);
      return {
        seeded: {
          home: seeded.home,
          waiting: [...seeded.waiting].sort((a, b) =>
            a.createdAt.localeCompare(b.createdAt),
          ),
        },
        live: null,
      };
    }
    // Only the browser fills the query cache; the server reads directly.
    const organizationId = activeOrganization();
    const connection = organizationId
      ? openSyncConnection(organizationId)
      : null;
    const held = HOME_SYNCED.every((entity) => connection?.holds(entity));
    const [base, seed] = await Promise.all([
      organizationId
        ? queryClient.ensureQueryData(homeBaseQuery(organizationId))
        : liveHomeBase(),
      held ? null : liveSyncSeed({ data: HOME_SYNCED }),
    ]);
    // Only on arrival (the document load, as after sign-in): Home in the
    // sidebar still opens home.
    if (typeof window === "undefined" && landsOnInbox(base))
      throw redirect({ to: "/inbox" });
    if (organizationId && base.roles.owner)
      void import("../features/billing/billing-api").then((billing) => {
        void queryClient.prefetchQuery(billing.billingQuery(organizationId));
        void queryClient.prefetchQuery(
          billing.billingUsageQuery(organizationId),
        );
      });
    const live: LiveHomePage = { base, seed, now: Date.now() };
    return { seeded: null, live };
  },
  pendingComponent: PendingHome,
  component: IndexPage,
});

const useFirstName = () =>
  RootRoute.useLoaderData().session?.user.firstName?.trim() || null;

function PendingHome() {
  return <HomeSkeleton firstName={useFirstName()} />;
}

function IndexPage() {
  const { seeded, live } = Route.useLoaderData();
  const firstName = useFirstName();
  if (live) return <LiveHome firstName={firstName} page={live} />;
  if (!seeded) return <HomeSkeleton firstName={firstName} />;
  return <HomePage firstName={firstName} load={seeded} />;
}

function LiveHome({
  page,
  firstName,
}: Readonly<{ page: LiveHomePage; firstName: string | null }>) {
  const load = useLiveHome(page);
  if (!load) return <HomeSkeleton firstName={firstName} />;
  return <HomePage firstName={firstName} load={load} />;
}
