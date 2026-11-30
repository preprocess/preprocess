import {
  HeadContent,
  Outlet,
  Scripts,
  createRootRoute,
  redirect,
  useRouter,
  useRouterState,
} from "@tanstack/react-router";
import { FluidProvider } from "@preprocess/ui/lib/fluid-provider";
import { createServerFn } from "@tanstack/react-start";
import { QueryClientProvider } from "@tanstack/react-query";
import { useEffect } from "react";
import type { ReactNode } from "react";

import { ProductShell } from "../components/product-shell";
import { PageNotFound } from "../components/route-states";
import { NavigationProgress } from "../components/navigation-progress";
import { loadProductSidebarOpen } from "../components/product-sidebar-open";
import { ProductSidebarOpenProvider } from "../components/product-sidebar-state";
import { ThemeProvider, ThemeScript } from "../components/theme-provider";
import { AuthProvider } from "../features/auth/auth-context";
import { safeRedirect } from "../features/auth/safe-redirect";
import {
  activateOrganization,
  loadDocument,
  needsName,
} from "../features/auth/session";
import { surfaceOf } from "../features/monitoring/feature-surfaces";
import {
  captureProductEvent,
  loadMonitoring,
  startMonitoring,
} from "../features/monitoring/posthog";
import { setActiveOrganization } from "../lib/active-organization";
import { onDataChanged } from "../lib/data-changed";
import { queryClient } from "../lib/query-client";
import { useSyncNotices } from "../lib/sync/notice";
import { OrganizationsProvider } from "../features/organizations/organizations-context";
import { SettingsEmptyArtScope } from "../features/settings/kit";
import { isOnboardingPath } from "../server/onboarding-path";
import { ScenarioToolbar } from "../scenarios/scenario-toolbar";
import { isPublicAuthPath } from "../server/public-auth-path";
import { isUnknownPath } from "../server/unknown-path";

import "@preprocess/ui/styles.css";
import "../styles.css";

// The Help menu's links: the install's docs, and our status page, which only
// our own stages set (spec 16).
const loadHelpLinks = createServerFn({ method: "GET" }).handler(async () => {
  const { docsUrl, statusUrl } = await import("../server/run-mode.server");
  return { docsUrl: docsUrl(), statusUrl: statusUrl() };
});

const NAME_PATH = "/onboarding/name";
// Approving `preprocess login` needs a session but renders without the shell.
const DEVICE_PATH = "/device";

// The root's one API read for a document. Checkout is looked up for the page
// being opened, except on the name and onboarding steps, which come first.
// beforeLoad and the loader ask with the same argument, so the API answers
// once per document unless activating an organization changes the session.
const loadRootDocument = (pathname: string, searchStr: string) =>
  loadDocument({
    data:
      pathname === NAME_PATH || isOnboardingPath(pathname)
        ? null
        : `${pathname}${searchStr}`,
  });

export const Route = createRootRoute({
  // The organization's name and logo in the shell and on General.
  staticData: { notices: () => ["settings:organization"] },
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      {
        name: "viewport",
        content: "width=device-width, initial-scale=1",
      },
      {
        title: "Preprocess",
      },
      {
        name: "description",
        content: "Build, deploy and supervise agents that work cases.",
      },
      { name: "robots", content: "noindex, nofollow" },
    ],
    links: [
      {
        rel: "preload",
        href: "/fonts/InterVariable.woff2",
        as: "font",
        type: "font/woff2",
        crossOrigin: "anonymous",
      },
      { rel: "icon", href: "/favicon.ico", sizes: "32x32" },
      { rel: "icon", href: "/favicon.svg", type: "image/svg+xml" },
      { rel: "apple-touch-icon", href: "/apple-touch-icon.png" },
      { rel: "manifest", href: "/site.webmanifest" },
    ],
  }),
  // Loaders run in parallel, so the active organization has to be set
  // before any of them asks the API for it. Only the document load needs it:
  // sign-in, invitations, and organization switches all reload the page.
  beforeLoad: async ({ location, matches }) => {
    const unknownPath = isUnknownPath(matches);
    if (typeof document !== "undefined") return { unknownPath };
    if (isPublicAuthPath(location.pathname)) return { unknownPath };
    const { session, organizations } = await loadRootDocument(
      location.pathname,
      location.searchStr,
    );
    if (!session || session.organizationId) return { unknownPath };
    const [first] = organizations;
    if (!first) return { unknownPath };
    await activateOrganization({ data: { organizationId: first.id } });
    // Read again now, before the loaders start, so they all share the
    // activated session instead of each asking for it.
    await loadRootDocument(location.pathname, location.searchStr);
    return { unknownPath };
  },
  loader: async ({ context, location }) => {
    const [sidebarOpen, monitoring, helpLinks] = await Promise.all([
      loadProductSidebarOpen(),
      loadMonitoring(),
      loadHelpLinks(),
    ]);

    const signedOut = {
      session: null,
      organizations: [],
      sidebarOpen,
      monitoring,
      helpLinks,
    };
    if (isPublicAuthPath(location.pathname)) return signedOut;

    // Every gate passes the page the person was going to along as `redirect`.
    const redirectTo = `${location.pathname}${location.searchStr}`;
    const { session, organizations, checkout } = await loadRootDocument(
      location.pathname,
      location.searchStr,
    );
    if (!session) {
      // A path no route matches is a 404 page for everyone, not sign-in.
      if (context.unknownPath) return signedOut;
      // TanStack Router redirects are Response objects, not Error instances.
      throw redirect({
        href: `/sign-in?redirect=${encodeURIComponent(redirectTo)}`,
      });
    }

    // Names come before everything else, however the person signed in.
    const onName = location.pathname === NAME_PATH;
    if (needsName(session.user) && !onName) {
      throw redirect({
        href: `${NAME_PATH}?redirect=${encodeURIComponent(redirectTo)}`,
      });
    }
    if (onName && !needsName(session.user)) throw redirect({ to: "/" });

    const onOnboarding = isOnboardingPath(location.pathname);

    if (!onName && !session.organizationId && !onOnboarding) {
      throw redirect({
        href:
          redirectTo === "/"
            ? "/onboarding"
            : `/onboarding?redirect=${encodeURIComponent(redirectTo)}`,
      });
    }
    if (!onName && session.organizationId && onOnboarding) {
      throw redirect({
        href: safeRedirect(
          new URLSearchParams(location.searchStr).get("redirect"),
        ),
      });
    }
    // Once cards are required, an Owner whose organization has no plan yet
    // goes to checkout to start Free (spec 16a), and comes back here.
    if (checkout) throw redirect({ href: checkout });

    return {
      session,
      organizations,
      sidebarOpen,
      monitoring,
      helpLinks,
    };
  },
  // Auth and organizations load with the document. Client navigation keeps
  // them, and organization switches reload the page.
  shouldReload: false,
  shellComponent: RootDocument,
  component: RootComponent,
  notFoundComponent: PageNotFound,
});

let navigationStarted: number | null = null;

function RootComponent() {
  const { session, organizations, sidebarOpen, monitoring } =
    Route.useLoaderData();
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  const router = useRouter();
  const userId = session?.user.id;
  const organizationId = session?.organizationId ?? null;
  setActiveOrganization(organizationId);
  useEffect(
    () =>
      startMonitoring(monitoring, userId ? { userId, organizationId } : null),
    [monitoring, userId, organizationId],
  );
  // One feature_viewed per page of a main surface, once its route resolves.
  const routeId = useRouterState({
    select: (state) =>
      state.status === "idle" ? state.matches.at(-1)?.routeId : undefined,
  });
  useEffect(
    () =>
      router.subscribe("onBeforeNavigate", () => {
        navigationStarted = performance.now();
      }),
    [router],
  );
  useEffect(() => {
    const surface = routeId && surfaceOf(routeId);
    if (surface) captureProductEvent("feature_viewed", { surface });
    if (surface && navigationStarted !== null)
      captureProductEvent("page_navigated", {
        surface,
        ms: Math.round(performance.now() - navigationStarted),
      });
    navigationStarted = null;
  }, [routeId, pathname]);
  useSyncNotices(organizationId, queryClient);
  useEffect(
    () =>
      onDataChanged(() => {
        void router.invalidate();
        void queryClient.invalidateQueries();
      }),
    [router],
  );
  // One shell for every product route, so navigating swaps only the page.
  const outlet =
    !session || isOnboardingPath(pathname) || pathname === DEVICE_PATH ? (
      <Outlet />
    ) : (
      <ProductShell>
        <SettingsEmptyArtScope>
          <Outlet />
        </SettingsEmptyArtScope>
      </ProductShell>
    );

  return (
    <QueryClientProvider client={queryClient}>
      <AuthProvider session={session}>
        <OrganizationsProvider organizations={organizations}>
          <ProductSidebarOpenProvider open={sidebarOpen}>
            {outlet}
            {import.meta.env.DEV ? <ScenarioToolbar /> : null}
          </ProductSidebarOpenProvider>
        </OrganizationsProvider>
      </AuthProvider>
    </QueryClientProvider>
  );
}

function RootDocument({ children }: Readonly<{ children: ReactNode }>) {
  return (
    // Do not set `className` on <html> — React would overwrite ThemeScript's
    // `dark`/`light` classes on hydrate and flash the theme toggle icons.
    <html lang="en" suppressHydrationWarning>
      <head>
        <ThemeScript defaultTheme="system" storageKey="preprocess-theme" />
        <HeadContent />
        {/* Outside head().meta, which keeps one meta per name. */}
        <meta
          name="theme-color"
          content="#fbf7f0"
          media="(prefers-color-scheme: light)"
        />
        <meta
          name="theme-color"
          content="#15120f"
          media="(prefers-color-scheme: dark)"
        />
      </head>
      <body className="fixed inset-0 h-svh overflow-hidden overscroll-none">
        <ThemeProvider defaultTheme="system" storageKey="preprocess-theme">
          <NavigationProgress />
          <FluidProvider shape="pill">{children}</FluidProvider>
        </ThemeProvider>
        <Scripts />
      </body>
    </html>
  );
}
