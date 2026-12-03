"use client";

import { Button } from "@preprocess/ui/components/button";
import { Tabs, TabsItem } from "@preprocess/ui/components/tabs";
import { Link, useNavigate } from "@tanstack/react-router";

import { useDirectorySync } from "./directory-sync-api";
import { DirectorySyncPanel } from "./directory-sync-panel";
import { SettingsRow, SettingsRows, SettingsSkeletonRows } from "./kit";
import { useSso } from "./sso-api";
import { SsoPanel } from "./sso-panel";

export type IdentityTab = "sso" | "directory-sync";

const TABS = [
  { tab: "sso", label: "Single sign-on" },
  { tab: "directory-sync", label: "Directory sync" },
] as const;

/**
 * Identity: Single sign-on and Directory sync as tabs of one settings page.
 * When neither is entitled the tabs give way to one locked card; when only
 * one is, its tab keeps the panel's own locked row. Nothing but skeleton rows
 * shows until both are known, so the tabs never flash before the locked card.
 */
export function IdentityPanel({ tab }: { tab: IdentityTab }) {
  const navigate = useNavigate();
  const sso = useSso();
  const sync = useDirectorySync();
  if (sso.isPending || sync.isPending)
    return <SettingsSkeletonRows count={3} />;
  const reason = sso.data?.access.reason;
  if (
    (reason === "plan" || reason === "license_missing") &&
    sync.data?.settings.reason === reason
  )
    return (
      <IdentityLocked
        link={
          reason === "license_missing"
            ? "license"
            : sso.data?.access.role === "owner"
              ? "plans"
              : null
        }
      />
    );
  return (
    <div className="flex flex-col gap-8">
      <Tabs
        aria-label="Identity"
        onSelect={(index) => {
          const next = TABS[index];
          if (next)
            void navigate({
              to: "/settings/organization/identity",
              search: (prev) => ({ ...prev, tab: next.tab }),
              replace: true,
            });
        }}
        selectedIndex={TABS.findIndex((item) => item.tab === tab)}
        stretch="mobile"
        variant="contained"
      >
        {TABS.map((item, index) => (
          <TabsItem index={index} key={item.tab} label={item.label} />
        ))}
      </Tabs>
      {tab === "directory-sync" ? <DirectorySyncPanel /> : <SsoPanel />}
    </div>
  );
}

function IdentityLocked({ link }: { link: "plans" | "license" | null }) {
  return (
    <SettingsRows>
      <SettingsRow description="SAML or OIDC sign-in" label="Single sign-on" />
      <SettingsRow
        description="People and groups over SCIM"
        label="Directory sync"
      />
      <SettingsRow
        className="min-h-14"
        label={
          <span className="text-muted-foreground">
            {link === "license"
              ? "Not in your license key"
              : "Available on Enterprise"}
          </span>
        }
      >
        {link === "license" ? (
          <Button asChild size="compact" variant="secondary">
            <Link to="/settings/organization/license">See License</Link>
          </Button>
        ) : link === "plans" ? (
          <Button asChild size="compact" variant="secondary">
            <Link to="/settings/organization/billing">See plans</Link>
          </Button>
        ) : null}
      </SettingsRow>
    </SettingsRows>
  );
}
