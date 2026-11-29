import { createFileRoute } from "@tanstack/react-router";

import { MembersPanel } from "../../../features/settings/members-panel";
import { PeopleTabs } from "../../../features/settings/people-tabs";

export const Route = createFileRoute("/settings/organization/members")({
  component: OrganizationMembers,
});

function OrganizationMembers() {
  return (
    <PeopleTabs selected="Members">
      <MembersPanel />
    </PeopleTabs>
  );
}
