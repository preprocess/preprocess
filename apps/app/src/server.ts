import { withRequestEvents } from "@preprocess/logs";
import handler from "@tanstack/react-start/server-entry";
import { env } from "cloudflare:workers";

// The app Worker: TanStack Start's handler, with one wide event per request
// for PostHog where configured (@preprocess/logs). The API's paths go
// straight to the API Worker over its service binding, before Start, so
// session cookies stay first-party and a /v1 call or the live sync socket
// pays for no router work.
const forwarded = (pathname: string) =>
  pathname.startsWith("/v1/") || pathname.startsWith("/api/auth/");

// The whole app stays out of search results, on every host. robots.txt
// allows crawling so crawlers can read the noindex header.
const ROBOTS_TXT = "User-agent: *\nAllow: /\n";
const X_ROBOTS_TAG = "noindex, nofollow";

const route = (request: Request) => {
  const url = new URL(request.url);
  const { pathname } = url;
  if (forwarded(pathname)) return env.API.fetch(request);
  if (pathname === "/robots.txt")
    return new Response(ROBOTS_TXT, {
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  if (pathname === "/sitemap.xml")
    return new Response("Not found", { status: 404 });
  // "/x/" moves to "/x" for good, query string included, in one hop.
  if (pathname.length > 1 && pathname.endsWith("/")) {
    url.pathname = pathname.replace(/\/+$/, "") || "/";
    return Response.redirect(url.toString(), 308);
  }
  return handler.fetch(request);
};

const noindex = (response: Response) => {
  if (response.webSocket) return response;
  const marked = new Response(response.body, response);
  marked.headers.set("X-Robots-Tag", X_ROBOTS_TAG);
  return marked;
};

export default {
  fetch: withRequestEvents("app", async (request: Request) =>
    noindex(await route(request)),
  ),
};
