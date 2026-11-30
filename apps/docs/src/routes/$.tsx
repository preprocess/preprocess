import { createFileRoute, notFound } from "@tanstack/react-router";
import { createServerFn, createServerOnlyFn } from "@tanstack/react-start";
import { env } from "cloudflare:workers";
import { useFumadocsLoader } from "fumadocs-core/source/client";
import { Suspense, use } from "react";

import { OpenAPIPage } from "@/components/api-page";
import { ApiUrlContext } from "@/components/configured";
import { DocsArticle } from "@/components/docs-article";
import { DocsShell } from "@/components/docs-shell";
import { useMDXComponents } from "@/components/mdx";
import { NotFound } from "@/components/not-found";
import { crumbsFor, TreeContext } from "@/components/page-tree";
import { docs } from "@/lib/collections";
import {
  apiDescription,
  canonical,
  notFoundTitle,
  ogImage,
  pageTitle,
  siteName,
} from "@/lib/head";
import { source } from "@/lib/source";

type Operation = { summary?: string };

// Everything head() needs, computed on the server: the title and description,
// the canonical URL (only with DOCS_URL), and the page's breadcrumbs.
const headFor = createServerOnlyFn(
  async (page: NonNullable<ReturnType<typeof source.getPage>>) => {
    const productionOrigin = env.DOCS_URL ? new URL(env.DOCS_URL).origin : null;
    const origin =
      productionOrigin ??
      (await import("@tanstack/react-start/server")).getRequestUrl().origin;
    let description = page.data.description;
    if (page.type === "openapi") {
      const props = page.data.getOpenAPIPageProps();
      const operation = props.operations?.[0];
      if (operation) {
        const paths = page.data.getSchema().bundled.paths as
          | Record<string, Record<string, Operation | undefined> | undefined>
          | undefined;
        description = apiDescription(
          operation.method,
          operation.path,
          paths?.[operation.path]?.[operation.method]?.summary,
        );
      }
    }
    const url = canonical(origin, page.url);
    return {
      title: pageTitle(
        page.url,
        page.data.title ?? "",
        page.type === "openapi",
      ),
      heading: page.data.title ?? "",
      description: description ?? null,
      home: page.url === "/",
      canonical: productionOrigin ? url : null,
      url,
      image: `${origin}${ogImage.path}`,
      crumbs: crumbsFor(source.getPageTree(), page.url).map((crumb) => ({
        name: crumb.label,
        url: canonical(origin, crumb.url ?? page.url),
      })),
    };
  },
);

type Head = Awaited<ReturnType<typeof headFor>>;

const jsonLd = (value: object) => ({
  type: "application/ld+json",
  children: JSON.stringify(value),
});

function headTags(head: Head | undefined) {
  if (!head)
    return {
      meta: [{ title: notFoundTitle }, { name: "robots", content: "noindex" }],
    };
  const description = head.description
    ? [
        { name: "description", content: head.description },
        { property: "og:description", content: head.description },
        { name: "twitter:description", content: head.description },
      ]
    : [];
  return {
    meta: [
      { title: head.title },
      ...description,
      { property: "og:type", content: head.home ? "website" : "article" },
      { property: "og:site_name", content: siteName },
      { property: "og:title", content: head.title },
      { property: "og:url", content: head.canonical ?? head.url },
      { property: "og:image", content: head.image },
      { property: "og:image:width", content: String(ogImage.width) },
      { property: "og:image:height", content: String(ogImage.height) },
      { property: "og:image:alt", content: ogImage.alt },
      { name: "twitter:card", content: "summary_large_image" },
      { name: "twitter:title", content: head.title },
      { name: "twitter:image", content: head.image },
    ],
    links: head.canonical ? [{ rel: "canonical", href: head.canonical }] : [],
    scripts: head.home
      ? []
      : [
          jsonLd({
            "@context": "https://schema.org",
            "@type": "TechArticle",
            headline: head.heading,
            ...(head.description && { description: head.description }),
            url: head.url,
          }),
          jsonLd({
            "@context": "https://schema.org",
            "@type": "BreadcrumbList",
            itemListElement: head.crumbs.map((crumb, index) => ({
              "@type": "ListItem",
              position: index + 1,
              name: crumb.name,
              item: crumb.url,
            })),
          }),
        ],
  };
}

const loadPage = createServerFn({ method: "GET" })
  .validator((slugs: string[]) => slugs)
  .handler(async ({ data: slugs }) => {
    const pageTree = await source.serializePageTree(source.getPageTree());
    const statusUrl = env.STATUS_URL ?? null;
    const page = source.getPage(slugs);
    if (!page)
      throw notFound({ data: { apiUrl: env.API_URL, pageTree, statusUrl } });
    if (page.type === "openapi")
      return {
        type: "openapi" as const,
        url: page.url,
        apiUrl: env.API_URL,
        title: page.data.title,
        head: await headFor(page),
        pageTree,
        props: page.data.getOpenAPIPageProps(),
        statusUrl,
      };
    return {
      type: "docs" as const,
      url: page.url,
      path: page.path,
      head: await headFor(page),
      apiUrl: env.API_URL,
      markdown: await page.data.getText("processed"),
      pageTree,
      statusUrl,
    };
  });

export const Route = createFileRoute("/$")({
  loader: async ({ params }) => {
    const data = await loadPage({
      data: params._splat?.split("/").filter(Boolean) ?? [],
    });
    if (data.type === "docs") await docs.getPage(data.path)?.preload();
    return data;
  },
  head: ({ loaderData }) => headTags(loaderData?.head),
  component: Page,
  notFoundComponent: ({ data }) => <NotFound data={data} />,
});

function Content({
  appUrl,
  markdown,
  path,
  statusUrl,
  tree,
  url,
}: {
  appUrl: string;
  markdown: string;
  path: string;
  statusUrl: string | null;
  tree: Parameters<typeof DocsArticle>[0]["tree"];
  url: string;
}) {
  const page = docs.getPage(path);
  if (!page) throw new Error(`Unknown page: ${path}`);
  const { toc } = use(page.load());
  const MDX = page.body;
  return (
    <DocsShell
      appUrl={appUrl}
      markdown={markdown}
      statusUrl={statusUrl}
      title={page.title}
      toc={toc}
      tree={tree}
    >
      <DocsArticle
        description={page.description}
        layout={url === "/" ? "home" : "guide"}
        title={page.title}
        tree={tree}
        url={url}
      >
        <TreeContext value={tree}>
          <MDX components={useMDXComponents()} />
        </TreeContext>
      </DocsArticle>
    </DocsShell>
  );
}

function Page() {
  const page = useFumadocsLoader(Route.useLoaderData());
  const appUrl = new URL(page.apiUrl).origin;
  if (page.type === "openapi")
    return (
      <DocsShell
        appUrl={appUrl}
        statusUrl={page.statusUrl}
        tree={page.pageTree}
      >
        <DocsArticle
          layout="api"
          title={page.title}
          tree={page.pageTree}
          url={page.url}
        >
          <div className="not-typeset">
            <OpenAPIPage {...page.props} />
          </div>
        </DocsArticle>
      </DocsShell>
    );
  return (
    <ApiUrlContext value={page.apiUrl}>
      <Suspense>
        <Content
          appUrl={appUrl}
          markdown={page.markdown}
          path={page.path}
          statusUrl={page.statusUrl}
          tree={page.pageTree}
          url={page.url}
        />
      </Suspense>
    </ApiUrlContext>
  );
}
