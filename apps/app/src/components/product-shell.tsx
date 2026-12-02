import {
  Avatar,
  AvatarFallback,
  avatarMarbleSeed,
} from "@preprocess/ui/components/avatar";
import { MenuItem } from "@preprocess/ui/components/menu-item";
import { DropdownSeparator } from "@preprocess/ui/components/dropdown";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
} from "@preprocess/ui/components/sidebar";
import {
  OrbitSparkle,
  Folder4,
  Home,
  Inbox,
  Moon,
  OpenRectArrowOut,
  Plus,
  Settings,
  Sun,
  User,
} from "@preprocess/ui/lib/icons";
import type { IconComponent } from "@preprocess/ui/lib/icon-context";
import { ShapeProvider } from "@preprocess/ui/lib/shape-context";
import { SurfaceProvider } from "@preprocess/ui/lib/surface-context";
import {
  Link,
  useMatches,
  useNavigate,
  useRouter,
  useRouterState,
} from "@tanstack/react-router";
import type { ServerMessage } from "@preprocess/sync/protocol";
import { useAuth } from "../features/auth/auth-context";
import { useContext, useEffect, useState, type ReactNode } from "react";

import { useInboxUnread } from "../features/inbox/inbox-reads";
import { SidebarNoticeStack } from "../features/notices/notice-stack";
import { pageFolds } from "../lib/page-folds";
import { useSyncStatus } from "../lib/sync/connection";
import { useIdleSyncConnection } from "../lib/sync/notice";
import { useOrganizations } from "../features/organizations/organizations-context";
import type { UserOrganization } from "../features/organizations/user-organization";
import { AppCommandMenu, AppCommandSearchTrigger } from "./app-command-menu";
import { CreateOrganizationDialog } from "./create-organization-dialog";
import { ProductSidebarOpenContext } from "./product-sidebar-state";
import { SidebarHelp } from "./sidebar-app/help";
import { SidebarInsetTopbar } from "./sidebar-app/inset-topbar";
import { SidebarUserFooter } from "./sidebar-app/user-footer";
import {
  SidebarWorkspaceHeader,
  WorkspaceTile,
} from "./sidebar-app/workspace-header";
import { useTheme } from "./theme-provider";

type NavItem = {
  to: "/" | "/inbox" | "/cases" | "/agents";
  label: string;
  icon: IconComponent;
  unread?: number;
};

const PRIMARY_DESTINATIONS: readonly NavItem["to"][] = [
  "/",
  "/inbox",
  "/cases",
  "/agents",
];

/**
 * Loads the main destinations' code and data once the page is idle, so the
 * first click on each lands at once. The router keeps that data for the next
 * visit and refreshes it in the background when it has gone stale.
 */
function usePreloadWhenIdle(
  destinations: readonly NavItem["to"][],
  enabled: boolean,
) {
  const router = useRouter();
  useEffect(() => {
    if (!enabled) return;
    const preload = () => {
      for (const to of destinations)
        void router.preloadRoute({ to }).catch(() => undefined);
    };
    if (typeof window.requestIdleCallback === "function") {
      const id = window.requestIdleCallback(preload, { timeout: 3000 });
      return () => window.cancelIdleCallback(id);
    }
    const id = window.setTimeout(preload, 1000);
    return () => window.clearTimeout(id);
  }, [router, destinations, enabled]);
}

/**
 * Same preload, once the tab's sync socket is live, so the preloads ask for
 * no seed. A socket that isn't live within a few seconds doesn't hold them
 * back. Only when page folds are on; off, the idle preload is main's.
 */
function usePreloadWhenSynced(
  destinations: readonly NavItem["to"][],
  enabled: boolean,
) {
  const router = useRouter();
  const organizationId = useAuth().organizationId ?? null;
  const connection = useIdleSyncConnection(enabled ? organizationId : null);
  const { status } = useSyncStatus(connection, "case");
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    const id = window.setTimeout(() => setLate(true), PRELOAD_LATEST_MS);
    return () => window.clearTimeout(id);
  }, [enabled]);
  const ready = enabled && (late || status === "live");
  useEffect(() => {
    if (!ready) return;
    for (const to of destinations)
      void router.preloadRoute({ to }).catch(() => undefined);
  }, [router, destinations, ready]);
}

/** Page folds on: preload after sync. Off: preload at idle, as main does. */
function usePreloadDestinations(destinations: readonly NavItem["to"][]) {
  const [folds, setFolds] = useState<boolean | null>(null);
  useEffect(() => {
    let gone = false;
    void pageFolds().then((on) => {
      if (!gone) setFolds(on);
    });
    return () => {
      gone = true;
    };
  }, []);
  usePreloadWhenIdle(destinations, folds === false);
  usePreloadWhenSynced(destinations, folds === true);
}

const PRELOAD_LATEST_MS = 5000;

function isCurrent(pathname: string, to: string) {
  return pathname === to || (to !== "/" && pathname.startsWith(`${to}/`));
}

function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const first = parts[0];
  const second = parts[1];
  if (first && second) {
    return `${first[0]}${second[0]}`.toUpperCase();
  }
  return (first ?? name).slice(0, 2).toUpperCase() || "?";
}

function displayName(user: { name: string; email: string }) {
  return user.name || user.email;
}

function resolveCurrentOrganization(
  organizations: UserOrganization[],
  organizationId: string | undefined,
): UserOrganization {
  return (
    organizations.find((candidate) => candidate.id === organizationId) ??
    organizations.find((candidate) => candidate.isCurrent) ??
    (organizationId
      ? { id: organizationId, name: "Organization" }
      : organizations[0]) ?? { id: "", name: "Organization" }
  );
}

export type OrganizationSwitcher = {
  organizations: UserOrganization[];
  current: UserOrganization;
  switching: boolean;
  switchTo: (organizationId: string) => Promise<void>;
};

function useOrganizationSwitcher(
  organizationsProp?: UserOrganization[],
): OrganizationSwitcher {
  const { organizationId, switchToOrganization } = useAuth();
  const contextOrganizations = useOrganizations();
  const organizations = organizationsProp ?? contextOrganizations;
  const current = resolveCurrentOrganization(organizations, organizationId);
  const [switching, setSwitching] = useState(false);

  async function switchTo(nextId: string) {
    if (!nextId || nextId === organizationId || switching) return;
    setSwitching(true);
    try {
      await switchToOrganization(nextId);
      window.location.reload();
    } catch {
      setSwitching(false);
    }
  }

  return { organizations, current, switching, switchTo };
}

function OrganizationHeader({
  switcher,
  onCreate,
}: {
  switcher: OrganizationSwitcher;
  onCreate: () => void;
}) {
  const navigate = useNavigate();
  const { organizations, current: org, switching, switchTo } = switcher;
  const checkedIndex = organizations.findIndex(
    (candidate) => candidate.id === org.id,
  );

  return (
    <SidebarWorkspaceHeader
      name={org.name}
      tile={<WorkspaceTile>{initialsOf(org.name).slice(0, 1)}</WorkspaceTile>}
      checkedIndex={checkedIndex >= 0 ? checkedIndex : undefined}
      menu={
        <>
          {organizations.map((candidate, index) => (
            <MenuItem
              checked={candidate.id === org.id}
              disabled={switching}
              index={index}
              key={candidate.id}
              label={candidate.name}
              onSelect={() => {
                void switchTo(candidate.id);
              }}
            />
          ))}
          <DropdownSeparator />
          <MenuItem
            icon={Settings}
            index={organizations.length}
            label="Organization settings"
            onSelect={() => {
              void navigate({ to: "/settings/organization" });
            }}
          />
          <MenuItem
            icon={Plus}
            index={organizations.length + 1}
            label="Create organization"
            onSelect={onCreate}
          />
        </>
      }
    />
  );
}

function UserFooter() {
  const { user, signOut } = useAuth();
  const navigate = useNavigate();
  const { resolvedTheme, setTheme } = useTheme();
  const name = user ? displayName(user) : "Account";
  const profilePictureUrl = user?.image ?? null;
  const dark = resolvedTheme === "dark";

  return (
    <SidebarUserFooter
      name={name}
      avatar={
        profilePictureUrl ? (
          <img
            alt=""
            className="size-5 rounded-full object-cover outline-1 -outline-offset-1 outline-black/10 dark:outline-white/10"
            src={profilePictureUrl}
          />
        ) : user ? (
          <Avatar className="size-5">
            <AvatarFallback name={avatarMarbleSeed(user)} />
          </Avatar>
        ) : (
          <span className="flex size-5 items-center justify-center rounded-full bg-hover text-muted-foreground">
            <User aria-hidden="true" className="size-3" />
          </span>
        )
      }
      menu={
        <>
          <MenuItem
            icon={Settings}
            index={0}
            label="Account settings"
            onSelect={() => {
              void navigate({ to: "/settings/account" });
            }}
          />
          <MenuItem
            icon={dark ? Sun : Moon}
            index={1}
            label={dark ? "Light mode" : "Dark mode"}
            onSelect={() => setTheme(dark ? "light" : "dark")}
          />
          <MenuItem
            icon={OpenRectArrowOut}
            index={2}
            label="Sign out"
            onSelect={() => {
              void signOut();
            }}
          />
        </>
      }
    />
  );
}

function NavRows({
  items,
  pathname,
  label,
}: {
  items: readonly NavItem[];
  pathname: string;
  label: string;
}) {
  return (
    // gap-1: the 4px between items every list in the app uses.
    <SidebarMenu aria-label={label} className="gap-1">
      {items.map((item) => (
        <SidebarMenuItem key={item.to}>
          <SidebarMenuButton
            icon={item.icon}
            isActive={isCurrent(pathname, item.to)}
            render={<Link to={item.to} />}
          >
            {item.label}
          </SidebarMenuButton>
          {item.unread ? (
            <SidebarMenuBadge>{item.unread}</SidebarMenuBadge>
          ) : null}
        </SidebarMenuItem>
      ))}
    </SidebarMenu>
  );
}

function ProductSidebar({
  organizations,
}: {
  organizations?: UserOrganization[];
}) {
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  const switcher = useOrganizationSwitcher(organizations);
  // The page's live sync snapshot, when its loader rendered with one.
  const seed = useMatches({
    select: (matches) => {
      for (let i = matches.length - 1; i >= 0; i--) {
        const data = matches[i].loaderData as
          { seed?: readonly ServerMessage[] | null } | undefined;
        if (data?.seed) return data.seed;
      }
      return null;
    },
  });
  const unread = useInboxUnread(useAuth().organizationId ?? null, seed);
  usePreloadDestinations(PRIMARY_DESTINATIONS);
  const [createOpen, setCreateOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const nav: readonly NavItem[] = [
    { to: "/", label: "Home", icon: Home },
    { to: "/inbox", label: "Inbox", icon: Inbox, unread: unread ?? undefined },
    { to: "/cases", label: "Cases", icon: Folder4 },
    { to: "/agents", label: "Agents", icon: OrbitSparkle },
  ];

  // The app is pill-shaped; the sidebar's rows and menus read better rounded.
  return (
    <ShapeProvider defaultShape="rounded">
      <Sidebar rail={false} variant="inset">
        <SidebarHeader>
          <OrganizationHeader
            onCreate={() => setCreateOpen(true)}
            switcher={switcher}
          />
          <AppCommandSearchTrigger onOpen={() => setSearchOpen(true)} />
        </SidebarHeader>
        <SidebarContent>
          <SidebarGroup>
            <NavRows
              items={nav}
              label="Primary navigation"
              pathname={pathname}
            />
          </SidebarGroup>
        </SidebarContent>
        <SidebarFooter>
          <SidebarNoticeStack />
          <SidebarHelp />
          <UserFooter />
        </SidebarFooter>
      </Sidebar>
      <AppCommandMenu
        onCreateOrganization={() => setCreateOpen(true)}
        onOpenChange={setSearchOpen}
        open={searchOpen}
        switcher={switcher}
      />
      {createOpen ? (
        <CreateOrganizationDialog
          onOpenChange={setCreateOpen}
          open={createOpen}
        />
      ) : null}
    </ShapeProvider>
  );
}

function ProductShell({
  children,
  organizations,
}: Readonly<{
  children?: ReactNode;
  organizations?: UserOrganization[];
}>) {
  const defaultOpen = useContext(ProductSidebarOpenContext);
  const ownsHeader = useMatches({
    select: (matches) =>
      matches.some((match) => match.staticData.ownsHeader === true),
  });

  return (
    <SidebarProvider
      className="h-svh"
      data-testid="product-shell"
      defaultOpen={defaultOpen}
      shortcut={null}
    >
      <ProductSidebar organizations={organizations} />
      <SidebarInset className="min-h-0 overflow-hidden">
        {ownsHeader ? null : <SidebarInsetTopbar />}
        {/* The inset panel paints surface-2 without declaring it, so elevated
            content (settings cards, popovers) would land on the same step. */}
        <SurfaceProvider value={2}>
          <main className="flex min-h-0 flex-1 flex-col overflow-hidden">
            {children}
          </main>
        </SurfaceProvider>
      </SidebarInset>
    </SidebarProvider>
  );
}

export { ProductShell };
