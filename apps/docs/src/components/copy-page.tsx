import { Button } from "@preprocess/ui/components/button";
import {
  DropdownContent,
  DropdownMenu,
  DropdownTrigger,
} from "@preprocess/ui/components/dropdown";
import { MenuItem } from "@preprocess/ui/components/menu-item";
import {
  ArrowUpRight,
  ChevronDown,
  Copy,
  FileText,
} from "@preprocess/ui/lib/icons";
import { typeClass } from "@preprocess/ui/lib/type-scale";
import { cn } from "@preprocess/ui/lib/utils";
import { useRouterState } from "@tanstack/react-router";
import { use, useState } from "react";

import { DocsContext } from "./docs-context";

const markdownPath = (pathname: string) =>
  pathname === "/" ? "/index.md" : `${pathname.replace(/\/$/, "")}.md`;

// Copy page: a menu of the ways to take the page's Markdown elsewhere. A
// labelled button in the right column, an icon button in the title row where
// the column is folded away.
export function CopyPage({ icon = false }: { icon?: boolean }) {
  const { markdown } = use(DocsContext);
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const [copied, setCopied] = useState(false);
  if (!markdown) return null;
  const path = markdownPath(pathname);
  const open = (href: string) => window.open(href, "_blank", "noopener");
  const ask = (host: string) => () => {
    const prompt = `Read ${window.location.origin}${path} so I can ask questions about it.`;
    open(`${host}${encodeURIComponent(prompt)}`);
  };
  return (
    <DropdownMenu>
      <DropdownTrigger
        render={
          icon ? (
            <Button
              aria-label="Copy page"
              className="size-8 shrink-0 text-muted-foreground"
              size="icon-compact"
              variant="ghost"
            >
              <Copy size={16} />
            </Button>
          ) : (
            <Button
              leadingIcon={Copy}
              trailingIcon={ChevronDown}
              variant="ghost"
            >
              Copy page
            </Button>
          )
        }
      />
      <DropdownContent align="end" className="w-64">
        <MenuItem
          icon={Copy}
          index={0}
          label={copied ? "Copied" : "Copy as Markdown"}
          onSelect={() => {
            void navigator.clipboard.writeText(markdown).then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            });
          }}
        />
        <MenuItem
          icon={FileText}
          index={1}
          label="View as Markdown"
          onSelect={() => open(path)}
        />
        <MenuItem
          index={2}
          label="Open in ChatGPT"
          onSelect={ask("https://chatgpt.com/?q=")}
          trailingIcon={ArrowUpRight}
        />
        <MenuItem
          index={3}
          label="Open in Claude"
          onSelect={ask("https://claude.ai/new?q=")}
          trailingIcon={ArrowUpRight}
        />
        <p
          className={cn(
            typeClass("caption"),
            "px-3 pt-2 pb-2.5 text-muted-foreground",
          )}
        >
          Every page is also served at {path}
        </p>
      </DropdownContent>
    </DropdownMenu>
  );
}
