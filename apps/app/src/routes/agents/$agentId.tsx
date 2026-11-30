import { Outlet, createFileRoute, notFound } from "@tanstack/react-router";

import { AgentNotFound } from "../../components/route-states";
import {
  getOrgAgent,
  type OrgAgentDetail,
} from "../../features/agents/list-org-agents";

export const Route = createFileRoute("/agents/$agentId")({
  staticData: {
    ownsHeader: true,
    notices: ({ loaderData }) =>
      loaderData ? [`agents:${(loaderData as OrgAgentDetail).agentId}`] : [],
  },
  loader: async ({ params }) => {
    const agent = await getOrgAgent({ data: params.agentId });
    if (!agent) throw notFound();
    return agent;
  },
  component: Outlet,
  notFoundComponent: AgentNotFound,
});
