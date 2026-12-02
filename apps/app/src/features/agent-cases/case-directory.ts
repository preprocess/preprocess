// The people and groups synced cases and inbox items name by id, held once
// per tab: the case list, the case room, the inbox and their preloads share
// one read, and a directory notice refreshes it.

import { activeOrganization } from "../../lib/active-organization";
import { pageFolds } from "../../lib/page-folds";
import { queryClient } from "../../lib/query-client";
import { liveCaseDirectory } from "./case-api";

export const caseDirectoryQuery = (organizationId: string) => ({
  queryKey: ["case-directory", organizationId],
  queryFn: () => liveCaseDirectory(),
  staleTime: Number.POSITIVE_INFINITY,
  meta: { notices: ["directory"] as const },
});

/**
 * A loader's directory. In the browser, when page folds are on, the tab's
 * copy, so every consumer of this document shares one read. Off, and on the
 * server, its own read.
 */
export const loadCaseDirectory = async () => {
  const organizationId = activeOrganization();
  if (typeof window === "undefined" || !organizationId || !(await pageFolds()))
    return liveCaseDirectory();
  return queryClient.ensureQueryData(caseDirectoryQuery(organizationId));
};
