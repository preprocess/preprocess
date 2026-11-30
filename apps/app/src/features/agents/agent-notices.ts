import type { AgentArea } from "@preprocess/sync/protocol";
import { getRouteApi } from "@tanstack/react-router";

const agentRoute = getRouteApi("/agents/$agentId");

/**
 * The change notices of the current agent's areas (lib/sync/notice.ts), for
 * queries under /agents/$agentId that know the agent by slug.
 */
export function useAgentNotices(...areas: AgentArea[]) {
  const { agentId } = agentRoute.useLoaderData();
  return areas.map((area) => `${area}:${agentId}` as const);
}
