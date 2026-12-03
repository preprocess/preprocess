import { createFileRoute, redirect } from "@tanstack/react-router";

import { OtelExportPanel } from "../../../features/settings/otel-export-panel";

// Developers › OTel Export. Runs and logs are on each agent's Observability
// section, so their old tabs here go to the agents.
export const Route = createFileRoute("/settings/organization/observability")({
  validateSearch: (
    search: Record<string, unknown>,
  ): { tab?: "runs" | "logs" } =>
    search.tab === "runs" || search.tab === "logs" ? { tab: search.tab } : {},
  beforeLoad: ({ search }) => {
    if (search.tab) throw redirect({ to: "/agents" });
  },
  component: OtelExportPanel,
});
