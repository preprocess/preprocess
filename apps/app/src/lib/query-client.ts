import { QueryClient } from "@tanstack/react-query";

// Settings data from the API. One client per browser tab; only the browser
// fills it, so a route loader prefetches into it only with the tab's
// organization (lib/active-organization.ts), which the server never has.
export const queryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: 30_000, retry: false } },
});
