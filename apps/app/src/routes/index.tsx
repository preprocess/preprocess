import { createFileRoute, redirect } from "@tanstack/react-router";

import { safeRedirect } from "../features/auth/safe-redirect";
import { landsOnInbox, loadHome } from "../features/home/home-api";
import { HomePage } from "../features/home/home-page";
import { HomeSkeleton } from "../features/home/home-skeleton";
import { activeOrganization } from "../lib/active-organization";
import { queryClient } from "../lib/query-client";
import { currentScenario } from "../scenarios/current-scenario";
import { Route as RootRoute } from "./__root";

// Home (PRE-178). An explicit ?redirect wins; people who only work cases
// arrive in the Inbox, with Home one click away in the sidebar.
export const Route = createFileRoute("/")({
  validateSearch: (search: Record<string, unknown>): { redirect?: string } =>
    typeof search.redirect === "string" ? { redirect: search.redirect } : {},
  loaderDeps: ({ search }) => ({ redirect: search.redirect }),
  loader: async ({ deps }) => {
    const next = safeRedirect(deps.redirect);
    if (next !== "/") throw redirect({ href: next });
    // The "loading" scenario shows the skeleton that client navigations show
    // while home loads.
    if (currentScenario().home === "loading") return { load: null };
    const load = await loadHome();
    // Only on arrival (the document load, as after sign-in): Home in the
    // sidebar still opens home.
    if (typeof window === "undefined" && landsOnInbox(load.home))
      throw redirect({ to: "/inbox" });
    const organizationId = activeOrganization();
    if (organizationId && load.home.roles.owner)
      void import("../features/billing/billing-api").then((billing) => {
        void queryClient.prefetchQuery(billing.billingQuery(organizationId));
        void queryClient.prefetchQuery(
          billing.billingUsageQuery(organizationId),
        );
      });
    return { load };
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
  const { load } = Route.useLoaderData();
  const firstName = useFirstName();
  if (!load) return <HomeSkeleton firstName={firstName} />;
  return <HomePage firstName={firstName} load={load} />;
}
