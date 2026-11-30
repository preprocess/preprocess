import { withRequestEvents } from "@preprocess/logs";
import handler from "@tanstack/react-start/server-entry";

import { handleLlmsRequest } from "@/lib/llms";
import { handleSeoRequest, withHostRobots } from "@/lib/seo";

// The docs Worker: redirects trailing slashes, serves /robots.txt,
// /sitemap.xml, /llms.txt, /llms-full.txt, and *.md directly, delegating
// everything else to TanStack Start, with one wide event per request for
// PostHog where configured (@preprocess/logs).
export default {
  fetch: withRequestEvents("docs", async (request: Request) => {
    const response =
      handleSeoRequest(request) ??
      (await handleLlmsRequest(request)) ??
      (await handler.fetch(request));
    return withHostRobots(request, response);
  }),
};
