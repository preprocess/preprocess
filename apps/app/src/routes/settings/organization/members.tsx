import { createFileRoute } from "@tanstack/react-router";

import { MembersPanel } from "../../../features/settings/members-panel";
import { membersQuery } from "../../../features/settings/members-query";
import { PeopleTabs } from "../../../features/settings/people-tabs";
import { activeOrganization } from "../../../lib/active-organization";
import { queryClient } from "../../../lib/query-client";

export const Route = createFileRoute("/settings/organization/members")({
  loader: () => {
    const organizationId = activeOrganization();
    if (organizationId)
      void queryClient.prefetchQuery(membersQuery(organizationId));
  },
  component: OrganizationMembers,
});

function OrganizationMembers() {
  return (
    <PeopleTabs selected="Members">
      <MembersPanel />
    </PeopleTabs>
  );
}
