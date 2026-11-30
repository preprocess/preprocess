import { createFileRoute } from "@tanstack/react-router";

import {
  IdentityPanel,
  type IdentityTab,
} from "../../../features/settings/identity-panel";

export const Route = createFileRoute("/settings/organization/identity")({
  validateSearch: (search: Record<string, unknown>): { tab?: IdentityTab } =>
    search.tab === "sso" || search.tab === "directory-sync"
      ? { tab: search.tab }
      : {},
  component: OrganizationIdentity,
});

function OrganizationIdentity() {
  return <IdentityPanel tab={Route.useSearch().tab ?? "sso"} />;
}
