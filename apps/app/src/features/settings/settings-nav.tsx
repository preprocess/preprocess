"use client";

// Settings' section sidebar (spec 14a): account and organization pages in
// one grouped list inside the page, the current page a filled row, and the
// sections of a long page as anchors under it. On a narrow panel it becomes
// a switcher above the page.

import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
} from "@preprocess/ui/components/sidebar-menu";
import { ScrollArea } from "@preprocess/ui/components/scroll-area";
import { Check, ChevronDown, TextAlignStart } from "@preprocess/ui/lib/icons";
import { fontWeights } from "@preprocess/ui/lib/font-weight";
import {
  popupScrollAreaClass,
  popupViewportClass,
} from "@preprocess/ui/lib/popup";
import { spring } from "@preprocess/ui/lib/springs";
import { ShapeProvider } from "@preprocess/ui/lib/shape-context";
import { Link, useRouterState } from "@tanstack/react-router";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import {
  type KeyboardEvent as ReactKeyboardEvent,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";

import { useBilling, useIsOwner } from "../billing/billing-api";
import { billingShown } from "../billing/billing-types";
import { useLicense } from "./license-api";
import { type SettingsRole, useAdministers, useSettingsRole } from "./use-role";

type Page = {
  to:
    | "/settings/account"
    | "/settings/organization"
    | "/settings/organization/members"
    | "/settings/organization/groups"
    | "/settings/organization/policies"
    | "/settings/organization/identity"
    | "/settings/organization/audit"
    | "/settings/organization/observability"
    | "/settings/organization/billing"
    | "/settings/organization/api-keys"
    | "/settings/organization/integrations"
    | "/settings/organization/secrets"
    | "/settings/organization/models"
    | "/settings/organization/license";
  label: string;
  roles?: readonly SettingsRole[];
  also?: readonly string[];
  anchors?: readonly { id: string; label: string }[];
  // The wide chrome (max-w-6xl) for pages whose tables need the width.
  wide?: true;
};

export const POLICY_SECTIONS = [
  { id: "guardrails", label: "Guardrails" },
  { id: "defaults", label: "Defaults" },
  { id: "network", label: "Network" },
  { id: "sandboxes", label: "Sandboxes" },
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
        to: "/settings/organization/policies",
        label: "Policies",
        roles: BUILDER_ROLES,
        anchors: POLICY_SECTIONS,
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
      {
        to: "/settings/organization/identity",
        label: "Identity",
        roles: ADMIN_ROLES,
      },
      {
        to: "/settings/organization/audit",
        label: "Audit & data",
        roles: ADMIN_ROLES,
      },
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
// Pages with roles show only to those roles, once the role has loaded, so no
// one lands on a page they can't use.

function useVisible() {
  const owner = useIsOwner();
  const billing = useBilling();
  const administers = useAdministers();
  const role = useSettingsRole();
  const showBilling =
    owner === true && Boolean(billing.data && billingShown(billing.data));
  const license = useLicense(administers === true);
  const showLicense = Boolean(license.data);
  return (page: Page) => {
    if (page.roles) return Boolean(role && page.roles.includes(role));
    switch (page.to) {
      case "/settings/organization/billing":
        return showBilling && !showLicense;
      case "/settings/organization/license":
        return showLicense;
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
        <nav aria-label="Settings" className="flex flex-col gap-6 px-3 py-8">
          {GROUPS.filter((group) => group.pages.some(visible)).map((group) => (
            <div className="flex flex-col gap-1" key={group.label}>
              <h2
                className="px-2 pb-2 text-caption text-muted-foreground"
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

/**
 * The page bar that replaces the sidebar on a narrow panel. Its list floats
 * over the page and closes on a choice, on Escape, and on a tap outside; it
 * does not move with the page's scroll.
 */
export function SettingsSwitcher() {
  const pathname = usePathname();
  const current = currentSettingsPage(pathname);
  const visible = useVisible();
  // The path the list was opened on, so a route change closes it.
  const [openPath, setOpenPath] = useState<string | null>(null);
  const open = openPath === pathname;
  const listId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const reduceMotion = useReducedMotion();

  useEffect(() => {
    if (!open) return;
    const focused =
      listRef.current?.querySelector<HTMLElement>('[aria-current="page"]') ??
      listRef.current?.querySelector<HTMLElement>("a");
    focused?.focus();
    function onPointerDown(event: PointerEvent) {
      if (!rootRef.current?.contains(event.target as Node)) setOpenPath(null);
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      setOpenPath(null);
      barRef.current?.focus();
    }
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  function moveFocus(event: ReactKeyboardEvent<HTMLDivElement>) {
    const links = Array.from(
      event.currentTarget.querySelectorAll<HTMLAnchorElement>("a"),
    );
    const index = links.indexOf(document.activeElement as HTMLAnchorElement);
    let next: number;
    switch (event.key) {
      case "ArrowDown":
        next = index + 1;
        break;
      case "ArrowUp":
        next = index - 1;
        break;
      case "Home":
        next = 0;
        break;
      case "End":
        next = links.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    links[Math.min(Math.max(next, 0), links.length - 1)]?.focus();
  }

  return (
    <div className="relative md:hidden" ref={rootRef}>
      <button
        aria-controls={listId}
        aria-expanded={open}
        className="flex h-12 w-full items-center gap-3 border-y border-border px-5 text-left"
        onClick={() => setOpenPath(open ? null : pathname)}
        ref={barRef}
        type="button"
      >
        <TextAlignStart
          aria-hidden
          className="size-[18px] shrink-0 text-muted-foreground"
        />
        <span
          className="min-w-0 flex-1 truncate text-body text-foreground"
          style={{ fontVariationSettings: fontWeights.semibold }}
        >
          {current?.label ?? "Settings"}
        </span>
        <motion.span
          animate={{ rotate: open ? 180 : 0 }}
          className="flex shrink-0 text-muted-foreground"
          transition={reduceMotion ? { duration: 0 } : spring.fast}
        >
          <ChevronDown aria-hidden className="size-[18px]" />
        </motion.span>
      </button>
      <AnimatePresence>
        {open ? (
          <motion.div
            animate={{ opacity: 1, y: 0, transition: spring.moderate }}
            className="absolute inset-x-0 top-full z-20 flex max-h-[520px] flex-col rounded-b-2xl border-b border-border bg-surface-2 pb-2 shadow-surface-5"
            exit={{ opacity: 0, transition: spring.moderate.exit }}
            id={listId}
            initial={{ opacity: 0, y: reduceMotion ? 0 : -4 }}
            onKeyDown={moveFocus}
            ref={listRef}
          >
            <ScrollArea
              className={popupScrollAreaClass}
              viewportClassName={popupViewportClass}
            >
              <nav aria-label="Settings sections" className="flex flex-col">
                {GROUPS.filter((group) => group.pages.some(visible)).map(
                  (group) => (
                    <div key={group.label}>
                      <p
                        className="px-5 pt-4 pb-2 text-caption text-muted-foreground"
                        style={{ fontVariationSettings: fontWeights.semibold }}
                      >
                        {group.label}
                      </p>
                      <div className="flex flex-col gap-1 px-2">
                        {group.pages.filter(visible).map((page) => {
                          const isCurrent = page.to === current?.to;
                          return (
                            <Link
                              activeOptions={{ exact: true }}
                              aria-current={isCurrent ? "page" : undefined}
                              className={`flex h-10 items-center justify-between gap-3 rounded-full px-3 text-body text-foreground outline-none focus-visible:ring-1 focus-visible:ring-(--focus-ring)${isCurrent ? " bg-active" : ""}`}
                              key={page.to}
                              onClick={() => setOpenPath(null)}
                              style={
                                isCurrent
                                  ? {
                                      fontVariationSettings:
                                        fontWeights.semibold,
                                    }
                                  : undefined
                              }
                              to={page.to}
                            >
                              {page.label}
                              {isCurrent ? (
                                <Check
                                  aria-hidden
                                  className="size-[18px] shrink-0"
                                />
                              ) : null}
                            </Link>
                          );
                        })}
                      </div>
                    </div>
                  ),
                )}
              </nav>
            </ScrollArea>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
