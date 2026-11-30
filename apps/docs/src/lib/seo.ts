import { env } from "cloudflare:workers";

import { canonical } from "./head";
import { source } from "./source";

// The production docs origin (DOCS_URL), unset on a self-hosted install
// without a docs domain: then there is no canonical and no noindex header.
export const docsOrigin = () =>
  env.DOCS_URL ? new URL(env.DOCS_URL).origin : null;

function robots(origin: string) {
  return [
    "User-agent: *",
    "Allow: /",
    "",
    `Sitemap: ${origin}/sitemap.xml`,
    "",
  ].join("\n");
}

const escapeXml = (value: string) =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function sitemap(origin: string) {
  const urls = source
    .getPages()
    .map(
      (page) =>
        `  <url><loc>${escapeXml(canonical(origin, page.url))}</loc></url>`,
    );
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...urls,
    "</urlset>",
    "",
  ].join("\n");
}

// /robots.txt, /sitemap.xml and the trailing-slash redirect, ahead of
// TanStack Start.
export function handleSeoRequest(request: Request): Response | null {
  const url = new URL(request.url);
  if (url.pathname !== "/" && url.pathname.endsWith("/")) {
    const pathname = url.pathname.replace(/\/+$/, "") || "/";
    return Response.redirect(new URL(pathname + url.search, url), 308);
  }
  if (request.method !== "GET" && request.method !== "HEAD") return null;
  const origin = docsOrigin() ?? url.origin;
  const cache = "public, max-age=300";
  if (url.pathname === "/robots.txt")
    return new Response(robots(origin), {
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": cache,
      },
    });
  if (url.pathname === "/sitemap.xml")
    return new Response(sitemap(origin), {
      headers: {
        "Content-Type": "application/xml; charset=utf-8",
        "Cache-Control": cache,
      },
    });
  return null;
}

// Every response from a host other than the production docs host (workers.dev,
// staging, previews) carries noindex; canonicals still point at production.
export function withHostRobots(request: Request, response: Response) {
  const origin = docsOrigin();
  if (!origin || new URL(request.url).host === new URL(origin).host)
    return response;
  const marked = new Response(response.body, response);
  marked.headers.set("X-Robots-Tag", "noindex");
  return marked;
}
