import { Tabs, TabsItem } from "@preprocess/ui/components/tabs";
import { createFileRoute, useNavigate } from "@tanstack/react-router";

import { AuditLogPanel } from "../../../features/settings/audit-log-panel";
import { RetentionPanel } from "../../../features/settings/retention-panel";
import { useRetentionRole } from "../../../features/settings/retention-api";

const TABS = [
  { tab: "log", label: "Audit log" },
  { tab: "retention", label: "Retention" },
] as const;

type Tab = (typeof TABS)[number]["tab"];

// Audit & data (PRE-186): the audit log and retention as tabs of one page,
// for Owners and Admins.
export const Route = createFileRoute("/settings/organization/audit")({
  validateSearch: (search: Record<string, unknown>): { tab?: Tab } =>
    search.tab === "log" || search.tab === "retention"
      ? { tab: search.tab }
      : {},
  component: AuditAndData,
});

function AuditAndData() {
  const navigate = useNavigate({ from: Route.fullPath });
  const tab = Route.useSearch().tab ?? "log";
  const retentionRole = useRetentionRole();
  return (
    <div className="flex flex-col gap-8">
      <div className="w-max">
        <Tabs
          aria-label="Audit & data"
          onSelect={(index) => {
            const next = TABS[index];
            if (next)
              void navigate({
                search: (prev) => ({ ...prev, tab: next.tab }),
                replace: true,
              });
          }}
          selectedIndex={TABS.findIndex((item) => item.tab === tab)}
        >
          {TABS.map((item, index) => (
            <TabsItem index={index} key={item.tab} label={item.label} />
          ))}
        </Tabs>
      </div>
      {tab === "retention" ? (
        retentionRole ? (
          <RetentionPanel role={retentionRole} />
        ) : null
      ) : (
        <AuditLogPanel />
      )}
    </div>
  );
}
