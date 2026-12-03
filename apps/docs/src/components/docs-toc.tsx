import { fontWeights } from "@preprocess/ui/lib/font-weight";
import { ChevronDown } from "@preprocess/ui/lib/icons";
import { typeClass } from "@preprocess/ui/lib/type-scale";
import { cn } from "@preprocess/ui/lib/utils";
import {
  TOCScrollArea,
  useItems,
  useTOCItems,
} from "fumadocs-ui/components/toc";
import { TOCItem, TOCItems } from "fumadocs-ui/components/toc/clerk";
import { useState } from "react";

import { CopyPage } from "./copy-page";
import { textOf } from "./page-tree";

// The table of contents in Fumadocs' clerk style: a track that follows each
// heading's depth and lights up the sections in view.
function TOCList({ onSelect }: { onSelect?: () => void }) {
  const items = useTOCItems();
  return (
    <TOCScrollArea className="docs-toc">
      <TOCItems>
        {items.map((item) => (
          <TOCItem item={item} key={item.url} onClick={onSelect} />
        ))}
      </TOCItems>
    </TOCScrollArea>
  );
}

function useCurrentSection() {
  return useItems().find((item) => item.active)?.original.title;
}

// The right column from xl: the page's contents, then Copy page.
export function RightColumn() {
  const hasToc = useTOCItems().length > 0;
  return (
    <div className="flex max-h-full min-h-0 flex-col">
      {hasToc ? (
        <nav
          aria-label="On this page"
          className="flex min-h-0 flex-col gap-2.5"
        >
          <p
            className={cn(typeClass("body"), "text-foreground")}
            style={{ fontVariationSettings: fontWeights.medium }}
          >
            On this page
          </p>
          <TOCList />
        </nav>
      ) : null}
      <div className={cn("-ml-3 shrink-0", hasToc && "mt-4")}>
        <CopyPage />
      </div>
    </div>
  );
}

// Below xl the right column folds into the article: a row that names the
// section in view and opens the same list in place.
export function FoldedToc() {
  const [open, setOpen] = useState(false);
  const current = useCurrentSection();
  return (
    <div
      className={cn(
        "mt-6 rounded-2xl shadow-[inset_0_0_0_1px_var(--border)] xl:hidden",
        open && "pb-3",
      )}
    >
      <button
        aria-expanded={open}
        className={cn(
          typeClass("body"),
          "flex h-12 w-full items-center gap-2 px-4 text-left text-foreground",
        )}
        onClick={() => setOpen(!open)}
        type="button"
      >
        <span className="min-w-0 flex-1 truncate">
          {current ? `On this page: ${textOf(current)}` : "On this page"}
        </span>
        <ChevronDown
          className={cn(
            "shrink-0 text-muted-foreground transition-transform",
            open && "rotate-180",
          )}
          size={16}
        />
      </button>
      {open ? (
        <div className="max-h-[50svh] overflow-y-auto px-4">
          <TOCList onSelect={() => setOpen(false)} />
        </div>
      ) : null}
    </div>
  );
}
