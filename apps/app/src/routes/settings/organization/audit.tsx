import { createFileRoute, redirect } from "@tanstack/react-router";

import { AuditLogPanel } from "../../../features/settings/audit-log-panel";

// Security › Audit log, for Owners and Admins. Links from the old tabbed
// Audit & data page keep working: ?tab=retention opens Data retention.
export const Route = createFileRoute("/settings/organization/audit")({
  beforeLoad: ({ search }) => {
    const { tab, ...rest } = search as Record<string, unknown>;
    if (tab === "retention")
      throw redirect({ to: "/settings/organization/retention", search: rest });
    if (tab !== undefined)
      throw redirect({ to: "/settings/organization/audit", search: rest });
  },
  component: AuditLogPanel,
});
