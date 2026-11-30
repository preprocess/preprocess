"use client";

// Settings' section sidebar (spec 14a): account and organization pages in
// one grouped list inside the page, the current page a filled row, and the
// sections of a long page as anchors under it. On a narrow panel it becomes
// a switcher above the page.

import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
} from "@preprocess/ui/components/select";
import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
} from "@preprocess/ui/components/sidebar-menu";
import { ScrollArea } from "@preprocess/ui/components/scroll-area";
import { fontWeights } from "@preprocess/ui/lib/font-weight";
import { ShapeProvider } from "@preprocess/ui/lib/shape-context";
import { Link, useNavigate, useRouterState } from "@tanstack/react-router";

import { useBilling, useIsOwner } from "../billing/billing-api";
import { billingShown } from "../billing/billing-types";
import { currentScenario } from "../../scenarios/current-scenario";
import { useLicense } from "./license-api";
import { type SettingsRole, useAdministers, useSettingsRole } from "./use-role";

type Page = {
  to:
    | "/settings/account"
    | "/settings/organization"
    | "/settings/organization/members"
    | "/settings/organization/groups"
    | "/settings/organization/defaults"
    | "/settings/organization/guardrails"
    | "/settings/organization/sso"
    | "/settings/organization/directory-sync"
    | "/settings/organization/audit-logs"
    | "/settings/organization/retention"
    | "/settings/organization/observability"
    | "/settings/organization/billing"
    | "/settings/organization/api-keys"
    | "/settings/organization/integrations"
    | "/settings/organization/secrets"
    | "/settings/organization/network"
    | "/settings/organization/sandboxes"
    | "/settings/organization/models"
    | "/settings/organization/license";
  label: string;
  roles?: readonly SettingsRole[];
  also?: readonly string[];
  anchors?: readonly { id: string; label: string }[];
  // The wide chrome (max-w-6xl) for pages whose tables need the width.
  wide?: true;
};

export const GUARDRAIL_SECTIONS = [
  { id: "requests", label: "Requests" },
  { id: "network", label: "Network" },
  { id: "spending", label: "Spending limit" },
  { id: "sandbox", label: "Sandbox size" },
  { id: "models", label: "Models" },
] as const;

// Who may open a page. A page without roles is open to everyone, or gated
// by its own rule in useVisible. Developers see Runtime pages read-only.
export const ADMIN_ROLES: readonly SettingsRole[] = ["owner", "admin"];
export const BUILDER_ROLES: readonly SettingsRole[] = [
  "owner",
  "admin",
  "developer",
];

const GROUPS: readonly { label: string; pages: readonly Page[] }[] = [
  {
    label: "Account",
    pages: [{ to: "/settings/account", label: "Profile" }],
  },
  {
    label: "Organization",
    pages: [
      { to: "/settings/organization", label: "General" },
      {
        to: "/settings/organization/members",
        label: "People",
        also: ["/settings/organization/groups"],
      },
      { to: "/settings/organization/billing", label: "Billing & license" },
      { to: "/settings/organization/license", label: "Billing & license" },
    ],
  },
  {
    label: "Runtime",
    pages: [
      {
        to: "/settings/organization/defaults",
        label: "Defaults",
        roles: BUILDER_ROLES,
      },
      {
        to: "/settings/organization/guardrails",
        label: "Guardrails",
        roles: BUILDER_ROLES,
        anchors: GUARDRAIL_SECTIONS,
      },
      {
        to: "/settings/organization/network",
        label: "Network",
        roles: BUILDER_ROLES,
      },
      {
        to: "/settings/organization/sandboxes",
        label: "Sandboxes",
        roles: BUILDER_ROLES,
      },
      {
        to: "/settings/organization/models",
        label: "Models",
        roles: BUILDER_ROLES,
      },
      {
        to: "/settings/organization/secrets",
        label: "Secrets",
        roles: ADMIN_ROLES,
      },
    ],
  },
  {
    label: "Developers",
    pages: [
      {
        to: "/settings/organization/api-keys",
        label: "API & webhooks",
        roles: ADMIN_ROLES,
      },
      {
        to: "/settings/organization/integrations",
        label: "Integrations",
        roles: ADMIN_ROLES,
      },
      {
        to: "/settings/organization/observability",
        label: "Observability",
        roles: BUILDER_ROLES,
        wide: true,
      },
    ],
  },
  {
    label: "Security",
    pages: [
      { to: "/settings/organization/sso", label: "Single sign-on" },
      {
        to: "/settings/organization/directory-sync",
        label: "Directory sync",
      },
      {
        to: "/settings/organization/audit-logs",
        label: "Audit log",
        roles: ADMIN_ROLES,
      },
      { to: "/settings/organization/retention", label: "Retention" },
    ],
  },
];

const PAGES = GROUPS.flatMap((group) =>
  group.pages.map((page) => ({ ...page, group: group.label })),
);

// The deepest page the path is under; group detail keeps Groups selected.
export function currentSettingsPage(pathname: string) {
  const path = pathname
    .replace(/\/+$/, "")
    .replace("/settings/organization_/", "/settings/organization/");
  const under = (to: string) => path === to || path.startsWith(`${to}/`);
  return PAGES.filter((page) => under(page.to) || page.also?.some(under)).sort(
    (a, b) => b.to.length - a.to.length,
  )[0];
}

/**
 * Whether the role may not open the page: known role, page gated to others.
 * Until the role loads nothing is denied, and gated pages stay out of the nav.
 */
export function deniedTo(
  page: { roles?: readonly SettingsRole[] } | undefined,
  role: SettingsRole | undefined,
) {
  return Boolean(role && page?.roles && !page.roles.includes(role));
}

// Billing shows only to the Owner, on our cloud with billing on, once the plan
// has started or billing holds for the organization; License takes its slot on
// a self-hosted install, for Owners and Admins, and in seeded license states.
// Retention shows to Owners and Admins, and in seeded retention states. Single
// sign-on and Directory sync show to Owners and Admins, and in seeded states
// but "member". Pages with roles show only to those roles, once the role has
// loaded, so no one lands on a page they can't use.

function useVisible() {
  const owner = useIsOwner();
  const billing = useBilling();
  const administers = useAdministers();
  const role = useSettingsRole();
  const showBilling =
    owner === true && Boolean(billing.data && billingShown(billing.data));
  const showRetention =
    administers === true || currentScenario().retention !== "live";
  const ssoState = currentScenario().sso;
  const showSso =
    ssoState === "live" ? administers === true : ssoState !== "member";
  const syncState = currentScenario()["directory-sync"];
  const showDirectorySync =
    syncState === "live" ? administers === true : syncState !== "member";
  const license = useLicense(administers === true);
  const showLicense = Boolean(license.data);
  return (page: Page) => {
    if (page.roles) return Boolean(role && page.roles.includes(role));
    switch (page.to) {
      case "/settings/organization/billing":
        return showBilling && !showLicense;
      case "/settings/organization/license":
        return showLicense;
      case "/settings/organization/retention":
        return showRetention;
      case "/settings/organization/sso":
        return showSso;
      case "/settings/organization/directory-sync":
        return showDirectorySync;
      default:
        return true;
    }
  };
}

function usePathname() {
  return useRouterState({ select: (state) => state.location.pathname });
}

export function SettingsNav() {
  const current = currentSettingsPage(usePathname());
  const hash = useRouterState({ select: (state) => state.location.hash });
  const visible = useVisible();
  return (
    <ShapeProvider defaultShape="rounded">
      <ScrollArea
        className="hidden min-h-0 w-[220px] shrink-0 border-r border-border/60 md:block"
        viewportClassName="scroll-fade overscroll-none"
      >
        <nav aria-label="Settings" className="flex flex-col gap-5 px-3 py-8">
          {GROUPS.filter((group) => group.pages.some(visible)).map((group) => (
            <div className="flex flex-col gap-1" key={group.label}>
              <h2
                className="px-2 text-caption text-muted-foreground"
                style={{ fontVariationSettings: fontWeights.semibold }}
              >
                {group.label}
              </h2>
              <SidebarMenu aria-label={group.label} className="gap-1">
                {group.pages.filter(visible).map((page) => (
                  <SidebarMenuItem key={page.to}>
                    <SidebarMenuButton
                      isActive={
                        page.to === current?.to && !(page.anchors && hash)
                      }
                      render={<Link to={page.to} />}
                    >
                      {page.label}
                    </SidebarMenuButton>
                    {page.anchors && page.to === current?.to ? (
                      <SidebarMenuSub>
                        {page.anchors.map((anchor) => (
                          <SidebarMenuSubItem key={anchor.id}>
                            <SidebarMenuSubButton
                              isActive={hash === anchor.id}
                              render={<Link hash={anchor.id} to={page.to} />}
                            >
                              {anchor.label}
                            </SidebarMenuSubButton>
                          </SidebarMenuSubItem>
                        ))}
                      </SidebarMenuSub>
                    ) : null}
                  </SidebarMenuItem>
                ))}
              </SidebarMenu>
            </div>
          ))}
        </nav>
      </ScrollArea>
    </ShapeProvider>
  );
}

/** The section switcher that replaces the sidebar on a narrow panel. */
export function SettingsSwitcher() {
  const navigate = useNavigate();
  const current = currentSettingsPage(usePathname());
  const visible = useVisible();
  const items = PAGES.filter(visible).map((page) => page.to);
  return (
    <div className="md:hidden">
      <Select
        onValueChange={(to) => {
          const page = PAGES.find((p) => p.to === to);
          if (page) void navigate({ to: page.to });
        }}
        value={current?.to ?? ""}
      >
        <SelectTrigger aria-label="Settings section" className="w-56" />
        <SelectContent>
          {GROUPS.filter((group) => group.pages.some(visible)).map((group) => (
            <SelectGroup key={group.label}>
              <SelectLabel
                style={{ fontVariationSettings: fontWeights.semibold }}
              >
                {group.label}
              </SelectLabel>
              {group.pages.filter(visible).map((page) => (
                <SelectItem
                  index={items.indexOf(page.to)}
                  key={page.to}
                  value={page.to}
                >
                  {page.label}
                </SelectItem>
              ))}
            </SelectGroup>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
