import { createFileRoute, getRouteApi } from "@tanstack/react-router";

import { AgentPage } from "../../../../features/agents/agent-page";
import {
  shortId,
  useTrace,
} from "../../../../features/observability/observability-api";
import { TracePage } from "../../../../features/observability/trace-page";

const agentRoute = getRouteApi("/agents/$agentId");

export const Route = createFileRoute("/agents/$agentId/observability_/$runId")({
  validateSearch: (search: Record<string, unknown>): { span?: string } =>
    typeof search.span === "string" ? { span: search.span } : {},
  component: AgentRunTrace,
});

// A run's trace, a detail page under the agent's Observability section.
function AgentRunTrace() {
  const agent = agentRoute.useLoaderData();
  const { runId } = Route.useParams();
  const { span } = Route.useSearch();
  const trace = useTrace(runId);
  return (
    <AgentPage
      agent={agent}
      detail={trace.data ? `Run ${trace.data.run.number}` : shortId(runId)}
      tab="observability"
      wide
    >
      <TracePage agent={agent.id} runId={runId} span={span} />
    </AgentPage>
  );
}
