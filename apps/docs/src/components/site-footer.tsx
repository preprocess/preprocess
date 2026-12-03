import { Tabs, TabsItem } from "@preprocess/ui/components/tabs";
import { Moon, Sun } from "@preprocess/ui/lib/icons";
import { typeClass } from "@preprocess/ui/lib/type-scale";
import { cn } from "@preprocess/ui/lib/utils";
import { useTheme } from "next-themes";
import { use, useEffect, useState } from "react";

import { DocsContext } from "./docs-context";
import { PageLink } from "./page-tree";
import { Wordmark } from "./wordmark";

// Light or dark, as kit Tabs. The system theme applies until the person
// picks one; the selection shows once the theme is known.
export function ThemeTabs({ className }: { className?: string }) {
  const { resolvedTheme, setTheme } = useTheme();
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  return (
    <Tabs
      aria-label="Theme"
      className={className}
      onSelect={(index) => setTheme(index === 1 ? "dark" : "light")}
      selectedIndex={mounted && resolvedTheme === "dark" ? 1 : 0}
    >
      <TabsItem icon={Sun} index={0} label="Light" />
      <TabsItem icon={Moon} index={1} label="Dark" />
    </Tabs>
  );
}

const link = "transition-colors hover:text-foreground";

// The end of every page: the wordmark and links on one row, then the
// copyright with the legal links and the theme.
export function SiteFooter() {
  const { statusUrl } = use(DocsContext);
  return (
    <footer
      className={cn(
        typeClass("body"),
        "flex flex-col gap-10 px-5 pt-10 pb-8 text-muted-foreground lg:px-6",
      )}
    >
      <div className="flex flex-col gap-5 sm:flex-row sm:items-center sm:justify-between">
        <PageLink className="flex items-center text-foreground" url="/">
          <Wordmark />
        </PageLink>
        <nav aria-label="Footer" className="flex flex-wrap gap-x-6 gap-y-2">
          <PageLink className={link} url="/">
            Documentation
          </PageLink>
          <a className={link} href="https://www.preprocess.com/changelog">
            Changelog
          </a>
          <a className={link} href="https://github.com/preprocess">
            GitHub
          </a>
          {statusUrl ? (
            <a className={link} href={statusUrl} rel="noopener">
              Status
            </a>
          ) : null}
          <a className={link} href="mailto:support@preprocess.com">
            Contact
          </a>
        </nav>
      </div>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <p>Preprocess, Inc. © {new Date().getFullYear()}</p>
        <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
          <a className={link} href="https://preprocess.com/privacy">
            Privacy policy
          </a>
          <a className={link} href="https://preprocess.com/terms">
            Terms
          </a>
          <ThemeTabs className="ml-auto sm:ml-0" />
        </div>
      </div>
    </footer>
  );
}
