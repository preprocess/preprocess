import { createFileRoute, getRouteApi } from "@tanstack/react-router";

import { AgentPage } from "../../../features/agents/agent-page";
import { AgentLogs } from "../../../features/logs/agent-logs";
import { ObservabilityTabs } from "../../../features/observability/observability-page";
import { RunsView } from "../../../features/observability/runs-view";

const agentRoute = getRouteApi("/agents/$agentId");

export const Route = createFileRoute("/agents/$agentId/observability")({
  validateSearch: (
    search: Record<string, unknown>,
  ): { tab?: "runs" | "logs" } =>
    search.tab === "runs" || search.tab === "logs" ? { tab: search.tab } : {},
  component: AgentObservabilityPage,
});

function AgentObservabilityPage() {
  const agent = agentRoute.useLoaderData();
  const { tab = "runs" } = Route.useSearch();
  return (
    <AgentPage agent={agent} tab="observability">
      <ObservabilityTabs selected={tab} tabs={["runs", "logs"]}>
        {(shown) =>
          shown === "logs" ? (
            <AgentLogs agentSlug={agent.id} />
          ) : (
            <RunsView agent={agent.id} />
          )
        }
      </ObservabilityTabs>
    </AgentPage>
  );
}
