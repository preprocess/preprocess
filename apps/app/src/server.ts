import { withRequestEvents } from "@preprocess/logs";
import handler from "@tanstack/react-start/server-entry";
import { env } from "cloudflare:workers";

// The app Worker: TanStack Start's handler, with one wide event per request
// for PostHog where configured (@preprocess/logs). The API's paths go
// straight to the API Worker over its service binding, before Start, so
// session cookies stay first-party and a /v1 call or the live sync socket
// pays for no router work.
const forwarded = (request: Request) => {
  const { pathname } = new URL(request.url);
  return pathname.startsWith("/v1/") || pathname.startsWith("/api/auth/");
};

export default {
  fetch: withRequestEvents("app", (request: Request) =>
    forwarded(request) ? env.API.fetch(request) : handler.fetch(request),
  ),
};
