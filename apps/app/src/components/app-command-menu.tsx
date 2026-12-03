import {
  CommandMenu,
  CommandMenuDialog,
  CommandMenuEmpty,
  CommandMenuFooter,
  CommandMenuInput,
  CommandMenuList,
  isMacPlatform,
  type CommandMenuItemData,
} from "@preprocess/ui/components/command-menu";
import {
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@preprocess/ui/components/sidebar";
import {
  BadgeCheck,
  OrbitSparkle,
  Folder4,
  Gauge,
  Globe,
  Inbox,
  Monitor,
  Moon,
  OpenRectArrowOut,
  Plug,
  Plus,
  Search,
  Settings,
  Shield,
  Sun,
  User,
  Users,
} from "@preprocess/ui/lib/icons";
import { useNavigate } from "@tanstack/react-router";
import { useAuth } from "../features/auth/auth-context";
import {
  ADMIN_ROLES,
  BUILDER_ROLES,
  deniedTo,
} from "../features/settings/settings-nav";
import {
  type SettingsRole,
  useSettingsRole,
} from "../features/settings/use-role";
import { useEffect, useMemo, useState } from "react";

import type { OrganizationSwitcher } from "./product-shell";
import { useTheme } from "./theme-provider";

type AppPath =
  | "/inbox"
  | "/cases"
  | "/agents"
  | "/settings/account"
  | "/settings/organization"
  | "/settings/organization/members"
  | "/settings/organization/groups"
  | "/settings/organization/audit"
  | "/settings/organization/retention"
  | "/settings/organization/identity"
  | "/settings/organization/api-keys"
  | "/settings/organization/integrations"
  | "/settings/organization/observability"
  | "/settings/organization/policies"
  | "/settings/organization/secrets";

const PAGES: readonly {
  to: AppPath;
  hash?: string;
  label: string;
  group: string;
  icon: CommandMenuItemData["icon"];
  keywords?: readonly string[];
  roles?: readonly SettingsRole[];
}[] = [
  {
    to: "/inbox",
    label: "Inbox",
    group: "Go to",
    icon: Inbox,
    keywords: ["notifications"],
  },
  { to: "/cases", label: "Cases", group: "Go to", icon: Folder4 },
  { to: "/agents", label: "Agents", group: "Go to", icon: OrbitSparkle },
  { to: "/settings/account", label: "Profile", group: "Account", icon: User },
  {
    to: "/settings/organization",
    label: "Organization settings",
    group: "Organization",
    icon: Settings,
  },
  {
    to: "/settings/organization/members",
    label: "Members",
    group: "Organization",
    icon: Users,
    keywords: ["invite", "team"],
  },
  {
    to: "/settings/organization/groups",
    label: "Groups",
    group: "Organization",
    icon: Users,
    keywords: ["developers", "access"],
  },
  {
    to: "/settings/organization/audit",
    label: "Audit log",
    group: "Security",
    icon: Shield,
    keywords: ["audit", "events", "integrity"],
    roles: ADMIN_ROLES,
  },
  {
    to: "/settings/organization/retention",
    label: "Data retention",
    group: "Security",
    icon: Shield,
    keywords: ["retention", "data", "delete", "storage"],
    roles: ADMIN_ROLES,
  },
  {
    to: "/settings/organization/identity",
    label: "Identity",
    group: "Security",
    icon: Shield,
    keywords: [
      "single sign-on",
      "sso",
      "saml",
      "oidc",
      "directory sync",
      "scim",
      "okta",
      "entra",
    ],
    roles: ADMIN_ROLES,
  },
  {
    to: "/settings/organization/api-keys",
    label: "API & webhooks",
    group: "Developers",
    icon: BadgeCheck,
    roles: ADMIN_ROLES,
    keywords: [
      "api keys",
      "byok",
      "bring your own key",
      "encryption",
      "webhooks",
      "events",
    ],
  },
  {
    to: "/settings/organization/integrations",
    label: "Integrations",
    group: "Developers",
    icon: Plug,
    keywords: [
      "mcp",
      "mcp servers",
      "model context protocol",
      "tools",
      "connectors",
      "github",
      "repositories",
      "repos",
      "push",
      "deploy",
      "app",
    ],
    roles: ADMIN_ROLES,
  },
  {
    to: "/settings/organization/observability",
    label: "Observability",
    group: "Developers",
    icon: Gauge,
    roles: BUILDER_ROLES,
    keywords: [
      "runs",
      "traces",
      "logs",
      "health",
      "opentelemetry",
      "otel",
      "export",
    ],
  },
  {
    to: "/settings/organization/policies",
    label: "Policies",
    group: "Runtime",
    icon: Shield,
    roles: BUILDER_ROLES,
    keywords: [
      "guardrails",
      "requests",
      "approvals",
      "defaults",
      "spending limit",
    ],
  },
  {
    to: "/settings/organization/secrets",
    label: "Secrets",
    group: "Runtime",
    icon: Shield,
    roles: ADMIN_ROLES,
    keywords: ["environment", "env", "variables"],
  },
  {
    to: "/settings/organization/policies",
    hash: "network",
    label: "Network",
    group: "Runtime",
    icon: Globe,
    roles: BUILDER_ROLES,
    keywords: ["allowlist", "blocklist", "internet", "urls"],
  },
  {
    to: "/settings/organization/policies",
    hash: "sandboxes",
    label: "Sandboxes",
    group: "Runtime",
    icon: Monitor,
    roles: BUILDER_ROLES,
    keywords: ["docker", "container", "image"],
  },
];

// ⌘K on a Mac, Ctrl K elsewhere. Read after mount so the server render and
// the first client render agree.
function useShortcutLabel() {
  const [label, setLabel] = useState("⌘K");
  useEffect(() => {
    if (!isMacPlatform()) setLabel("Ctrl K");
  }, []);
  return label;
}

/** The "Search" row at the top of the sidebar. */
export function AppCommandSearchTrigger({ onOpen }: { onOpen: () => void }) {
  const shortcut = useShortcutLabel();
  return (
    <SidebarMenu aria-label="Search">
      <SidebarMenuItem>
        <SidebarMenuButton icon={Search} onClick={onOpen}>
          Search
        </SidebarMenuButton>
        <SidebarMenuBadge>{shortcut}</SidebarMenuBadge>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}

export function AppCommandMenu({
  open,
  onOpenChange,
  switcher,
  onCreateOrganization,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  switcher: OrganizationSwitcher;
  onCreateOrganization: () => void;
}) {
  const navigate = useNavigate();
  const { signOut } = useAuth();
  const { resolvedTheme, setTheme } = useTheme();
  const dark = resolvedTheme === "dark";
  const role = useSettingsRole();

  const items = useMemo((): CommandMenuItemData[] => {
    const pages = PAGES.filter(
      (page) => !page.roles || (role !== undefined && !deniedTo(page, role)),
    ).map((page): CommandMenuItemData => ({
      value: page.hash ? `${page.to}#${page.hash}` : page.to,
      label: page.label,
      action: `Open ${page.label}`,
      group: page.group,
      icon: page.icon,
      keywords: page.keywords,
      onSelect: () => {
        void navigate({ to: page.to, hash: page.hash });
      },
    }));
    const organizations = switcher.organizations
      .filter((candidate) => candidate.id !== switcher.current.id)
      .map((candidate): CommandMenuItemData => ({
        value: `organization:${candidate.id}`,
        label: `Switch to ${candidate.name}`,
        group: "Organization",
        disabled: switcher.switching,
        onSelect: () => {
          void switcher.switchTo(candidate.id);
        },
      }));
    return [
      ...pages,
      ...organizations,
      {
        value: "organization:create",
        label: "Create organization",
        group: "Organization",
        icon: Plus,
        onSelect: onCreateOrganization,
      },
      {
        value: "theme",
        label: dark ? "Switch to light mode" : "Switch to dark mode",
        group: "Preferences",
        icon: dark ? Sun : Moon,
        keywords: ["theme", "appearance"],
        onSelect: () => setTheme(dark ? "light" : "dark"),
      },
      {
        value: "sign-out",
        label: "Sign out",
        group: "Preferences",
        icon: OpenRectArrowOut,
        keywords: ["log out"],
        onSelect: () => {
          void signOut();
        },
      },
    ];
  }, [role, dark, navigate, onCreateOrganization, setTheme, signOut, switcher]);

  return (
    <CommandMenuDialog
      description="Go to a page or run an action."
      onOpenChange={onOpenChange}
      open={open}
      title="Search"
    >
      <CommandMenu items={items}>
        <CommandMenuInput placeholder="Search pages and actions…" />
        <CommandMenuList>
          <CommandMenuEmpty>Nothing matches.</CommandMenuEmpty>
        </CommandMenuList>
        <CommandMenuFooter />
      </CommandMenu>
    </CommandMenuDialog>
  );
}
