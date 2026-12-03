import { createFileRoute } from "@tanstack/react-router";

import { RetentionPanel } from "../../../features/settings/retention-panel";
import { useRetentionRole } from "../../../features/settings/retention-api";

// Security › Data retention, for Owners and Admins.
export const Route = createFileRoute("/settings/organization/retention")({
  component: DataRetention,
});

function DataRetention() {
  const role = useRetentionRole();
  return role ? <RetentionPanel role={role} /> : null;
}
