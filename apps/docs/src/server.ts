import { withRequestEvents } from "@preprocess/logs";
import handler from "@tanstack/react-start/server-entry";

import { handleLlmsRequest } from "@/lib/llms";

// The docs Worker: serves /llms.txt, /llms-full.txt, and *.md directly,
// delegating everything else to TanStack Start, with one wide event per
// request for PostHog where configured (@preprocess/logs).
export default {
  fetch: withRequestEvents("docs", async (request: Request) => {
    const llms = await handleLlmsRequest(request);
    return llms ?? handler.fetch(request);
  }),
};
