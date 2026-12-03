import { createFileRoute, redirect } from "@tanstack/react-router";
import { createServerFn, createServerOnlyFn } from "@tanstack/react-start";

const server = createServerOnlyFn(
  () => import("../../../../server/api.server"),
);

// The agent a run belongs to, by slug; null when the run can't be read.
const runAgent = createServerFn({ method: "GET" })
  .validator((runId: string) => runId)
  .handler(async ({ data }) => {
    const { activeOrgJson } = await server();
    const page = await activeOrgJson<{
      items: { id: string; agentSlug: string }[];
    }>("/runs?limit=1&search=" + encodeURIComponent(data)).catch(() => null);
    return page?.items.find((run) => run.id === data)?.agentSlug ?? null;
  });

// A trace's old address in Settings: the trace is on its agent's
// Observability section now.
export const Route = createFileRoute(
  "/settings/organization_/observability/$runId",
)({
  validateSearch: (
    search: Record<string, unknown>,
  ): { span?: string; agent?: string } => ({
    ...(typeof search.span === "string" && { span: search.span }),
    ...(typeof search.agent === "string" && { agent: search.agent }),
  }),
  loader: async ({ params, location }) => {
    const search = location.search as { span?: string; agent?: string };
    const agent = search.agent ?? (await runAgent({ data: params.runId }));
    if (!agent) throw redirect({ to: "/agents" });
    throw redirect({
      to: "/agents/$agentId/observability/$runId",
      params: { agentId: agent, runId: params.runId },
      search: search.span ? { span: search.span } : {},
    });
  },
});
