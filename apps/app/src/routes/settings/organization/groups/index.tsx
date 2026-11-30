import { createFileRoute, useNavigate } from "@tanstack/react-router";

import { useOrganizationId } from "../../../../features/auth/auth-context";
import {
  createGroup,
  groupSummaries,
} from "../../../../features/groups/group-store";
import {
  GroupsList,
  PAGE_FORWARD,
} from "../../../../features/groups/groups-panel";
import { PeopleTabs } from "../../../../features/settings/people-tabs";

export const Route = createFileRoute("/settings/organization/groups/")({
  staticData: { notices: () => ["settings:groups", "directory"] },
  loader: () => groupSummaries(),
  component: OrganizationGroupsPage,
});

function OrganizationGroupsPage() {
  const navigate = useNavigate();
  const organizationId = useOrganizationId();

  return (
    <PeopleTabs selected="Groups">
      <GroupsList
        groups={Route.useLoaderData()}
        onCreate={async (name) => {
          const group = await createGroup(organizationId, name);
          await navigate({
            to: "/settings/organization/groups/$groupId",
            params: { groupId: group.id },
            viewTransition: PAGE_FORWARD,
          });
          return group;
        }}
      />
    </PeopleTabs>
  );
}
