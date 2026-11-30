import { createFileRoute } from "@tanstack/react-router";

import {
  type ObservabilityTab,
  ObservabilityPage,
} from "../../../features/observability/observability-page";

const TABS: readonly ObservabilityTab[] = ["runs", "logs", "export"];

export const Route = createFileRoute("/settings/organization/observability")({
  validateSearch: (
    search: Record<string, unknown>,
  ): { tab?: ObservabilityTab } =>
    TABS.includes(search.tab as ObservabilityTab)
      ? { tab: search.tab as ObservabilityTab }
      : {},
  component: OrganizationObservability,
});

function OrganizationObservability() {
  const { tab } = Route.useSearch();
  return <ObservabilityPage tab={tab ?? "runs"} />;
}
