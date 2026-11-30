import { type QueryClient, queryOptions } from "@tanstack/react-query";

import { orgApi } from "../auth/client";
import type { Log } from "./agent-logs";

// A log record whole, for a row whose data the index cut at 4 KB.
export const wholeLog = (organizationId: string, id: string) =>
  queryOptions({
    queryKey: ["log", organizationId, id],
    queryFn: () => orgApi<Log>(organizationId, `/logs/${id}`),
    staleTime: Infinity,
  });

// Hovering or focusing a truncated row fetches its record, so opening the row
// usually finds it already loaded.
export const preloadWholeLog = (
  client: QueryClient,
  organizationId: string,
  log: Pick<Log, "id" | "dataTruncated">,
) => {
  if (log.dataTruncated)
    void client.prefetchQuery(wholeLog(organizationId, log.id));
};
