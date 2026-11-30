import { createFileRoute } from "@tanstack/react-router";

import { PoliciesPanel } from "../../../features/settings/policies-panel";

export const Route = createFileRoute("/settings/organization/policies")({
  validateSearch: (search: Record<string, unknown>): { request?: string } =>
    typeof search.request === "string" ? { request: search.request } : {},
  component: OrganizationPolicies,
});

function OrganizationPolicies() {
  return <PoliciesPanel request={Route.useSearch().request} />;
}
