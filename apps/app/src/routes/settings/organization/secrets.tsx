import { createFileRoute } from "@tanstack/react-router";

import { SecretsSection } from "../../../features/developers/secret-list";
import { activeOrganization } from "../../../lib/active-organization";
import { queryClient } from "../../../lib/query-client";

export const Route = createFileRoute("/settings/organization/secrets")({
  loader: () => {
    const organizationId = activeOrganization();
    if (organizationId)
      void import("../../../features/developers/secret-list").then((module) => {
        void queryClient.prefetchQuery(module.secretsQuery(organizationId));
      });
  },
  component: SecretsSection,
});
