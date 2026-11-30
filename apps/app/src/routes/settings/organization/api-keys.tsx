import { createFileRoute } from "@tanstack/react-router";

import { KeysAndWebhooks } from "../../../features/developers/keys-and-webhooks";
import { activeOrganization } from "../../../lib/active-organization";
import { queryClient } from "../../../lib/query-client";

export const Route = createFileRoute("/settings/organization/api-keys")({
  loader: () => {
    const organizationId = activeOrganization();
    if (organizationId)
      void import("../../../features/developers/keys-and-webhooks").then(
        (module) => {
          void queryClient.prefetchQuery(module.apiKeysQuery(organizationId));
          void queryClient.prefetchQuery(module.webhooksQuery(organizationId));
        },
      );
  },
  component: KeysAndWebhooks,
});
