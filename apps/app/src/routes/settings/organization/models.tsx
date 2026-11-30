import { createFileRoute } from "@tanstack/react-router";

import { ModelsPanel } from "../../../features/models/models-panel";
import { activeOrganization } from "../../../lib/active-organization";
import { queryClient } from "../../../lib/query-client";

export const Route = createFileRoute("/settings/organization/models")({
  loader: () => {
    const organizationId = activeOrganization();
    if (organizationId)
      void import("../../../features/models/models-api").then((module) => {
        void queryClient.prefetchQuery(module.modelsQuery(organizationId));
      });
  },
  component: ModelsPanel,
});
