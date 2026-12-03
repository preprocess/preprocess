import { fontWeights } from "@preprocess/ui/lib/font-weight";
import { ArrowRight, ChevronLeftIcon } from "@preprocess/ui/lib/icons";
import { typeClass } from "@preprocess/ui/lib/type-scale";
import { cn } from "@preprocess/ui/lib/utils";
import * as PageTree from "fumadocs-core/page-tree";
import { useTOCItems } from "fumadocs-ui/components/toc";
import { use, type ReactNode } from "react";

import { CopyPage } from "./copy-page";
import { DocsContext } from "./docs-context";
import { FoldedToc, RightColumn } from "./docs-toc";
import { PageLink, pageLabel, sectionFor, textOf } from "./page-tree";

function Neighbours({ tree, url }: { tree: PageTree.Root; url: string }) {
  const { previous, next } = PageTree.findNeighbour(tree, url);
  const section = sectionFor(tree, url);
  if ((!previous && !next) || !section) return null;
  const card = (page: PageTree.Item, label: string, forward: boolean) => (
    <PageLink
      className={cn(
        "flex items-center gap-3 rounded-2xl px-4 py-3.5 shadow-[inset_0_0_0_1px_var(--border)] transition-colors hover:bg-hover",
        forward ? "sm:col-start-2" : "",
      )}
      url={page.url}
    >
      {forward ? null : (
        <ChevronLeftIcon className="shrink-0 text-muted-foreground" size={16} />
      )}
      <span
        className={cn(
          "flex min-w-0 flex-1 flex-col",
          forward ? "items-end text-right" : "items-start text-left",
        )}
      >
        <span className={cn(typeClass("caption"), "text-muted-foreground")}>
          {label}
        </span>
        <span
          className={cn(
            typeClass("subtitle"),
            "max-w-full truncate text-foreground",
          )}
          style={{ fontVariationSettings: fontWeights.medium }}
        >
          {pageLabel(section, page)}
        </span>
      </span>
      {forward ? (
        <ArrowRight className="shrink-0 text-muted-foreground" size={16} />
      ) : null}
    </PageLink>
  );
  return (
    <nav aria-label="Next steps" className="grid gap-3 pt-6 sm:grid-cols-2">
      {previous ? card(previous, "Previous", false) : null}
      {next ? card(next, "Next", true) : null}
    </nav>
  );
}

// One docs page as a document: the section name, a large title and a lead
// paragraph, the body in a reading column with the right column beside it
// (below xl it folds into the article), then the pages either side. API pages are wide enough for their examples column.
export function DocsArticle({
  title,
  description,
  layout = "guide",
  tree,
  url,
  children,
}: {
  title: ReactNode;
  description?: ReactNode;
  layout?: "home" | "guide" | "api";
  tree: PageTree.Root;
  url: string;
  children: ReactNode;
}) {
  const toc = useTOCItems();
  const { markdown } = use(DocsContext);
  const rail = layout !== "api" && (toc.length > 0 || !!markdown);
  const section = sectionFor(tree, url);
  return (
    <>
      <div className="docs-article @container">
        <div
          className={cn(
            "flex w-full gap-8 px-5 pt-4 pb-8 lg:pt-12 lg:pb-16 xl:gap-16",
            layout === "api" ? "lg:px-10" : "lg:pr-12 lg:pl-16",
          )}
        >
          <article
            className={cn(
              "w-full min-w-0",
              layout === "api" ? "mx-auto max-w-[1048px]" : "flex-1",
            )}
          >
            {layout === "home" ? (
              children
            ) : (
              <>
                <div className="flex h-8 items-center justify-between">
                  <p
                    className={cn(
                      typeClass("caption"),
                      "text-muted-foreground",
                    )}
                    style={{ fontVariationSettings: fontWeights.medium }}
                  >
                    {section ? textOf(section.name) : null}
                  </p>
                  {layout === "guide" ? (
                    <div className="xl:hidden">
                      <CopyPage icon />
                    </div>
                  ) : null}
                </div>
                <h1
                  className={cn(
                    typeClass("display"),
                    "mt-3 tracking-[-0.03em] text-foreground lg:mt-8",
                  )}
                  data-page-title
                  style={{ fontVariationSettings: fontWeights.medium }}
                >
                  {title}
                </h1>
                {description ? (
                  <p className="mt-3 text-[15px] leading-6 text-muted-foreground sm:mt-4 sm:text-[17px] sm:leading-7">
                    {description}
                  </p>
                ) : null}
                {layout === "guide" && toc.length > 0 ? <FoldedToc /> : null}
                <div className="typeset docs-prose mt-8">{children}</div>
              </>
            )}
            <Neighbours tree={tree} url={url} />
          </article>
          {rail ? (
            <aside className="docs-app-step sticky top-28 ml-auto hidden max-h-[calc(100svh-10rem)] w-[200px] shrink-0 self-start xl:block">
              <RightColumn />
            </aside>
          ) : null}
        </div>
      </div>
    </>
  );
}
