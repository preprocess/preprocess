// The people and groups synced cases and inbox items name by id, held once
// per tab: the case list, the case room, the inbox and their preloads share
// one read, and a directory notice refreshes it.

import { activeOrganization } from "../../lib/active-organization";
import { queryClient } from "../../lib/query-client";
import { liveCaseDirectory } from "./case-api";

export const caseDirectoryQuery = (organizationId: string) => ({
  queryKey: ["case-directory", organizationId],
  queryFn: () => liveCaseDirectory(),
  staleTime: Number.POSITIVE_INFINITY,
  meta: { notices: ["directory"] as const },
});

/** A loader's directory: the tab's copy in the browser; the server reads it. */
export const loadCaseDirectory = () => {
  const organizationId = activeOrganization();
  return organizationId
    ? queryClient.ensureQueryData(caseDirectoryQuery(organizationId))
    : liveCaseDirectory();
};
