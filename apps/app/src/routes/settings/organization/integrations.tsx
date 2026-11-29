import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";

import { NoAccessArt } from "../../../components/empty-art";
import { GitHubSettings } from "../../../features/developers/github-section";
import {
  McpServers,
  type ConnectResult,
} from "../../../features/developers/mcp-servers";
import { SettingsEmpty } from "../../../features/settings/kit";
import { SettingsStacked } from "../../../features/settings/settings-widgets";
import { useAdministers } from "../../../features/settings/use-role";

type IntegrationsSearch = { connected?: string; connect_error?: string };

const CONNECT_ERRORS = ["cancelled", "expired", "refused"] as const;

export const Route = createFileRoute("/settings/organization/integrations")({
  validateSearch: (search: Record<string, unknown>): IntegrationsSearch => ({
    ...(typeof search.connected === "string" && {
      connected: search.connected,
    }),
    ...(typeof search.connect_error === "string" && {
      connect_error: search.connect_error,
    }),
  }),
  component: OrganizationIntegrations,
});

/** What agents connect to outside Preprocess: GitHub and MCP servers. */
function OrganizationIntegrations() {
  const administers = useAdministers();
  const search = Route.useSearch();
  const navigate = useNavigate();
  // The OAuth callback sends the browser back here with the outcome; it is
  // shown once, and the query is dropped so a reload doesn't repeat it.
  const [connectResult] = useState<ConnectResult | null>(() => {
    if (search.connected) return { connected: search.connected };
    const error = CONNECT_ERRORS.find((kind) => kind === search.connect_error);
    return error ? { connectError: error } : null;
  });
  useEffect(() => {
    if (search.connected || search.connect_error)
      void navigate({
        to: "/settings/organization/integrations",
        search: {},
        replace: true,
      });
  }, [navigate, search.connected, search.connect_error]);

  if (administers === false)
    return (
      <SettingsEmpty
        art={<NoAccessArt />}
        description="Only organization Owners and Admins can manage integrations."
        title="Admin access required"
      />
    );
  return (
    <SettingsStacked>
      <div className="scroll-mt-8" id="github">
        <GitHubSettings />
      </div>
      <div className="scroll-mt-8" id="mcp">
        <McpServers connectResult={connectResult} />
      </div>
    </SettingsStacked>
  );
}
