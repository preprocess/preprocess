import { Button } from "@preprocess/ui/components/button";
import {
  CommandMenu,
  CommandMenuDialog,
  CommandMenuEmpty,
  CommandMenuFooter,
  CommandMenuInput,
  CommandMenuItem,
  CommandMenuList,
  isMacPlatform,
  type CommandMenuItemData,
} from "@preprocess/ui/components/command-menu";
import { ScrollArea } from "@preprocess/ui/components/scroll-area";
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetTitle,
} from "@preprocess/ui/components/sheet";
import {
  Sidebar,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarInset,
  SidebarProvider,
} from "@preprocess/ui/components/sidebar";
import {
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
} from "@preprocess/ui/components/sidebar-menu";
import { Tabs, TabsItem } from "@preprocess/ui/components/tabs";
import { fontWeights } from "@preprocess/ui/lib/font-weight";
import {
  ArrowUpRight,
  Braces,
  ChevronRight,
  CircleHelp,
  FileText,
  Hash,
  Menu,
  Search,
  TextAlignStart,
  X,
} from "@preprocess/ui/lib/icons";
import { ShapeProvider } from "@preprocess/ui/lib/shape-context";
import { SurfaceProvider } from "@preprocess/ui/lib/surface-context";
import { typeClass } from "@preprocess/ui/lib/type-scale";
import { cn } from "@preprocess/ui/lib/utils";
import type * as SearchModule from "@preprocess/search";
import type { SearchPage } from "@preprocess/search";
import { useRouter, useRouterState } from "@tanstack/react-router";
import type { TOCItemType } from "fumadocs-core/toc";
import type * as PageTree from "fumadocs-core/page-tree";
import { TOCProvider } from "fumadocs-ui/components/toc";
import {
  Fragment,
  useEffect,
  useMemo,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";

import { DocsContext } from "./docs-context";
import {
  contains,
  firstPage,
  folderPages,
  PageLink,
  pageLabel,
  rowLabel,
  sectionFor,
  sectionsOf,
  textOf,
} from "./page-tree";
import { SiteFooter, ThemeTabs } from "./site-footer";
import { Wordmark } from "./wordmark";

// The docs sit on one surface: the page, top bar, sidebar and footer are all
// surface-1, and structure comes from spacing and hairlines. The sections
// are kit Tabs in the top bar; below lg they take a row under it. Fumadocs
// supplies the page tree and the search index.

// Sections whose anchors became pages of their own. The server never sees a
// hash, so the page redirects old links once it loads.
const movedAnchors: Record<string, Record<string, string>> = {
  "/sdk": {
    tools: "/sdk/tools",
    secrets: "/sdk/secrets",
    "mcp-servers": "/sdk/mcp-servers",
    "output-schema": "/sdk/output-schema",
    approvals: "/sdk/approvals",
    "groups-and-schedules": "/sdk/groups-and-schedules",
    sandbox: "/sdk/sandbox",
    memory: "/sdk/memory",
    "searching-past-cases": "/sdk/searching-past-cases",
  },
  "/cli": {
    deploy: "/cli/deploy",
    "keep-settings-in-step": "/cli/settings",
    "logs-and-evals": "/cli/logs-and-evals",
    reference: "/cli/reference",
  },
};

// HTTP methods take the status hues, the docs' only use of them.
const methodHue: Record<string, string> = {
  GET: "var(--success)",
  POST: "var(--info)",
  PUT: "var(--warning)",
  PATCH: "var(--warning)",
  DELETE: "var(--destructive)",
};

const methodLabel = (method: string) => (method === "DELETE" ? "DEL" : method);

// The method badge is a fixed 2.5rem at the row's right inset; the label
// truncates a step before it.
const methodGutter = {
  "--row-gutter": "3.5rem",
  "--row-gutter-hover": "3.5rem",
} as CSSProperties;

// An API operation's row: its label, with the HTTP method as the row's badge.
function PageRow({
  item,
  pathname,
}: {
  item: PageTree.Item;
  pathname: string;
}) {
  const { label, method } = rowLabel(item.name);
  return (
    <SidebarMenuSubItem>
      <SidebarMenuSubButton
        isActive={item.url === pathname}
        render={<PageLink url={item.url} />}
        style={method ? methodGutter : undefined}
      >
        {label}
      </SidebarMenuSubButton>
      {method ? (
        <SidebarMenuBadge
          className={cn(
            typeClass("micro", "compact"),
            "top-1 w-10 justify-end font-mono",
          )}
          style={{
            color: methodHue[method],
            fontVariationSettings: fontWeights.medium,
          }}
        >
          {methodLabel(method)}
        </SidebarMenuBadge>
      ) : null}
    </SidebarMenuSubItem>
  );
}

// A folder (an API tag): a row whose chevron opens its pages in place.
function FolderRow({
  folder,
  pathname,
}: {
  folder: PageTree.Folder;
  pathname: string;
}) {
  const current = contains(folder, pathname);
  const [open, setOpen] = useState(current);
  useEffect(() => {
    if (current) setOpen(true);
  }, [current]);
  return (
    <SidebarMenuItem>
      <SidebarMenuButton aria-expanded={open} onClick={() => setOpen(!open)}>
        {textOf(folder.name)}
      </SidebarMenuButton>
      <SidebarMenuBadge>
        <ChevronRight
          className={cn(
            "transition-transform duration-150",
            open && "rotate-90",
          )}
          size={14}
        />
      </SidebarMenuBadge>
      <SidebarMenuSub className="ml-0 border-l-0 pl-0" open={open}>
        {folderPages(folder).map((page) => (
          <PageRow item={page} key={page.url} pathname={pathname} />
        ))}
      </SidebarMenuSub>
    </SidebarMenuItem>
  );
}

// One section's pages: its first page, then its pages and folders, in
// groups under the quiet labels the section's separators name.
function SectionRows({
  pathname,
  section,
}: {
  pathname: string;
  section: PageTree.Folder;
}) {
  const groups: { label?: string; nodes: PageTree.Node[] }[] = [
    { nodes: section.index ? [section.index] : [] },
  ];
  for (const node of section.children)
    if (node.type === "separator")
      groups.push({ label: textOf(node.name), nodes: [] });
    else groups[groups.length - 1]?.nodes.push(node);

  return groups.map((group, index) => {
    if (group.nodes.length === 0) return null;
    const menu = (
      <SidebarMenu
        aria-label={group.label ?? textOf(section.name)}
        className="gap-0.5"
      >
        {group.nodes.map((node, key) =>
          node.type === "page" ? (
            <SidebarMenuItem key={node.url}>
              <SidebarMenuButton
                isActive={node.url === pathname}
                render={<PageLink url={node.url} />}
              >
                {pageLabel(section, node)}
              </SidebarMenuButton>
            </SidebarMenuItem>
          ) : node.type === "folder" ? (
            <FolderRow folder={node} key={key} pathname={pathname} />
          ) : null,
        )}
      </SidebarMenu>
    );
    return group.label ? (
      <SidebarGroup className="px-0 pt-4" key={index}>
        <SidebarGroupLabel
          className={cn(
            typeClass("caption"),
            "h-auto px-2 pb-1.5 text-muted-foreground",
          )}
        >
          {group.label}
        </SidebarGroupLabel>
        {menu}
      </SidebarGroup>
    ) : (
      <Fragment key={index}>{menu}</Fragment>
    );
  });
}

function useShortcutLabel() {
  const [label, setLabel] = useState("⌘K");
  useEffect(() => {
    if (!isMacPlatform()) setLabel("Ctrl K");
  }, []);
  return label;
}

function SearchTrigger({ onOpen }: { onOpen: () => void }) {
  const shortcut = useShortcutLabel();
  return (
    <button
      className={cn(
        typeClass("body"),
        "flex h-9 w-full items-center gap-2 rounded-full pr-2 pl-3 text-muted-foreground shadow-[inset_0_0_0_1px_var(--border)] transition-colors hover:text-foreground",
      )}
      onClick={onOpen}
      type="button"
    >
      <Search className="shrink-0" size={16} />
      <span className="min-w-0 flex-1 truncate text-left">
        Search documentation
      </span>
      <kbd
        className={cn(
          typeClass("micro"),
          "flex h-5 items-center rounded-md bg-surface-2 px-1.5 font-sans text-muted-foreground shadow-[inset_0_0_0_1px_var(--border)]",
        )}
      >
        {shortcut}
      </kbd>
    </button>
  );
}

// The GitHub mark (Octicons mark-github, MIT). The kit's icon set carries no
// brand marks, so the docs draw GitHub's own.
function GitHubMark({ className = "size-4" }: { className?: string }) {
  return (
    <svg
      aria-hidden
      className={className}
      fill="currentColor"
      viewBox="0 0 16 16"
    >
      <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z" />
    </svg>
  );
}

function GitHubLink({
  className,
  variant = "ghost",
}: {
  className?: string;
  variant?: "ghost" | "tertiary";
}) {
  return (
    <Button
      aria-label="GitHub"
      className={cn("text-muted-foreground hover:text-foreground", className)}
      render={
        <a
          href="https://github.com/preprocess"
          rel="noopener"
          target="_blank"
        />
      }
      size="icon-sm"
      title="GitHub"
      variant={variant}
    >
      <GitHubMark />
    </Button>
  );
}

const supportHref = "mailto:support@preprocess.com";

function OpenApp({
  appUrl,
  className,
}: {
  appUrl: string;
  className?: string;
}) {
  return (
    <Button
      className={className}
      render={<a href={appUrl} />}
      trailingIcon={ArrowUpRight}
    >
      Open the app
    </Button>
  );
}

// The docs' sections as kit Tabs, as shipped: the current one on the floating
// pill. A tab opens its section's first page.
function SectionTabs({
  className,
  tree,
}: {
  className?: string;
  tree: PageTree.Root;
}) {
  const router = useRouter();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const sections = sectionsOf(tree);
  const current = sectionFor(tree, pathname);
  return (
    <Tabs
      aria-label="Docs sections"
      className={className}
      onSelect={(index) => {
        const url = sections[index] && firstPage(sections[index]);
        if (url) void router.navigate({ href: url });
      }}
      selectedIndex={Math.max(0, current ? sections.indexOf(current) : 0)}
    >
      {sections.map((section, index) => (
        <TabsItem
          index={index}
          key={index}
          label={textOf(section.name)}
          onFocus={() => {
            const url = firstPage(section);
            if (url)
              void router.preloadRoute({
                to: "/$",
                params: { _splat: url.slice(1) },
              });
          }}
          onMouseEnter={() => {
            const url = firstPage(section);
            if (url)
              void router.preloadRoute({
                to: "/$",
                params: { _splat: url.slice(1) },
              });
          }}
        />
      ))}
    </Tabs>
  );
}

// The sidebar beside the page on wide screens: search first, then the
// current section's pages. The sheet below lg holds the same rows.
function SidebarRows({
  onSearch,
  tree,
}: {
  onSearch: () => void;
  tree: PageTree.Root;
}) {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const section = sectionFor(tree, pathname);
  return (
    <>
      <div className="shrink-0 px-3 pt-4 pb-2">
        <SearchTrigger onOpen={onSearch} />
      </div>
      <nav
        aria-label={section ? textOf(section.name) : "Documentation"}
        className="min-h-0 flex-1 px-3 pt-1 pb-6"
      >
        {section ? <SectionRows pathname={pathname} section={section} /> : null}
      </nav>
    </>
  );
}

type SearchItem = CommandMenuItemData & {
  url: string;
  parts?: { text: string; match: boolean }[];
  hit?: boolean;
};

type SearchEngine = typeof SearchModule & {
  index: ReturnType<typeof SearchModule.createSearchIndex>;
};

// Orama and the index load on first open, not with the page.
let engine: Promise<SearchEngine> | undefined;
function loadEngine() {
  engine ??= Promise.all([
    import("@preprocess/search"),
    fetch("/api/search").then((response): Promise<SearchPage[]> => {
      if (!response.ok) throw new Error(`search index: ${response.status}`);
      return response.json();
    }),
  ]).then(([search, pages]) => ({
    ...search,
    index: search.createSearchIndex(pages),
  }));
  engine.catch(() => (engine = undefined));
  return engine;
}

// Where each page sits, for the line under a search hit: its section, or
// for an API operation its tag and method.
function pageIndex(tree: PageTree.Root) {
  const pages = new Map<
    string,
    { label: string; group: string; path: string; api: boolean }
  >();
  for (const section of sectionsOf(tree)) {
    const group = textOf(section.name);
    const api = firstPage(section) === "/api";
    const visit = (folder: PageTree.Folder, path: string) => {
      const items = folder.index ? [folder.index] : [];
      for (const child of folder.children)
        if (child.type === "page") items.push(child);
        else if (child.type === "folder") visit(child, textOf(child.name));
      for (const page of items) {
        const { method } = rowLabel(page.name);
        pages.set(page.url, {
          label: pageLabel(section, page),
          group,
          path: method ? `${path} · ${method}` : path,
          api,
        });
      }
    };
    visit(section, group);
  }
  return pages;
}

function Highlighted({ parts }: { parts: { text: string; match: boolean }[] }) {
  return parts.map((part, index) =>
    part.match ? (
      <mark
        className="bg-transparent text-foreground"
        key={index}
        style={{ fontVariationSettings: fontWeights.medium }}
      >
        {part.text}
      </mark>
    ) : (
      <Fragment key={index}>{part.text}</Fragment>
    ),
  );
}

function SearchRow({ item }: { item: SearchItem }) {
  return (
    <CommandMenuItem className={cn(item.hit && "ps-8")} value={item.value}>
      <span className="flex min-w-0 flex-1 items-baseline gap-2">
        <span
          className={cn(
            "[text-box:trim-both_cap_alphabetic] -my-1 py-1",
            item.hit ? "min-w-0 flex-1 truncate" : "shrink-0",
          )}
        >
          {item.parts ? <Highlighted parts={item.parts} /> : item.label}
        </span>
        {item.description ? (
          <span
            className={cn(
              "[text-box:trim-both_cap_alphabetic] -my-1 min-w-0 truncate py-1 text-muted-foreground",
              item.hit && "max-w-2/5 shrink-0",
            )}
          >
            {item.description}
          </span>
        ) : null}
      </span>
    </CommandMenuItem>
  );
}

function DocsSearch({
  open,
  onOpenChange,
  tree,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tree: PageTree.Root;
}) {
  const router = useRouter();
  const [search, setSearch] = useState("");
  const [ready, setReady] = useState<SearchEngine>();
  useEffect(() => {
    if (open && !ready) void loadEngine().then(setReady, () => undefined);
  }, [open, ready]);
  const pages = useMemo(() => pageIndex(tree), [tree]);
  const items = useMemo((): SearchItem[] => {
    const go = (url: string) => () => {
      void router.navigate({ href: url });
    };
    const term = search.trim();
    if (term === "")
      return [...pages]
        .filter(([, page]) => page.path === page.group)
        .map(([url, page]) => ({
          url,
          value: url,
          label: page.label,
          description: page.path,
          group: page.group,
          icon: page.api ? Braces : FileText,
          onSelect: go(url),
        }));
    if (!ready) return [];
    return ready.searchIndex(ready.index, term).flatMap((result) => {
      const page = pages.get(result.url);
      const label = page?.label ?? result.title;
      const group = page?.group ?? "Guides";
      return [
        {
          url: result.url,
          value: `page:${result.url}`,
          label,
          parts: ready.snippet(label, term),
          description: result.description,
          group,
          icon: page?.api ? Braces : FileText,
          onSelect: go(result.url),
        },
        ...result.hits.map((hit, index) => ({
          url: hit.url,
          value: `${hit.kind}:${hit.url}:${index}`,
          label: hit.text,
          action: `Open ${hit.heading ?? hit.text}`,
          parts: ready.snippet(hit.text, term),
          description: hit.heading,
          group,
          hit: true,
          icon: hit.kind === "heading" ? Hash : TextAlignStart,
          onSelect: go(hit.url),
        })),
      ];
    });
  }, [pages, ready, router, search]);

  return (
    <CommandMenuDialog
      description="Search the docs."
      onOpenChange={onOpenChange}
      open={open}
      title="Search"
    >
      <CommandMenu
        filter={() => true}
        items={items}
        onQueryChange={setSearch}
        query={search}
      >
        <CommandMenuInput placeholder="Search documentation" />
        <CommandMenuList
          renderItem={(item) => <SearchRow item={item as SearchItem} />}
        >
          <CommandMenuEmpty>
            {search.trim() && !ready ? "Loading…" : "No results found"}
          </CommandMenuEmpty>
        </CommandMenuList>
        <CommandMenuFooter />
      </CommandMenu>
    </CommandMenuDialog>
  );
}

// The sidebar, the content column and the right rail sit as one group that
// centres above groupWidth. The section tabs start where the column does:
// after the sidebar and one gutter.
const sidebarWidth = 256;
const gutter = 64;
const groupWidth = 1712;

// Wide screens: the lockup, the section tabs and the way into the app on one
// bar, with no border under it.
function TopBar({ appUrl, tree }: { appUrl: string; tree: PageTree.Root }) {
  return (
    <header className="sticky top-0 z-30 hidden h-16 shrink-0 bg-surface-1 lg:block">
      <div className="mx-auto flex h-full w-full max-w-[1712px] items-center gap-4 px-6 min-[1713px]:pr-12 min-[1713px]:pl-3">
        <PageLink className="flex w-[200px] shrink-0 items-center" url="/">
          <Wordmark />
          <span className="sr-only">Docs</span>
        </PageLink>
        <div
          className="absolute top-1/2 -translate-y-1/2"
          style={{
            left: `calc(max(0px, (100% - ${groupWidth}px) / 2) + ${sidebarWidth + gutter}px)`,
          }}
        >
          <SectionTabs tree={tree} />
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-1">
          <Button
            className="pl-3 text-muted-foreground hover:text-foreground"
            render={<a href={supportHref} />}
            variant="ghost"
          >
            <span className="inline-flex items-center gap-1.5">
              <CircleHelp size={14} />
              Support
            </span>
          </Button>
          <GitHubLink />
          <OpenApp appUrl={appUrl} />
        </div>
      </div>
    </header>
  );
}

// Below lg: the lockup at the left, then search and the menu control at the
// right edge, with the section tabs in a row under them.
function MobileHeader({
  onMenu,
  onSearch,
  tree,
}: {
  onMenu: () => void;
  onSearch: () => void;
  tree: PageTree.Root;
}) {
  return (
    <div className="sticky top-0 z-30 shrink-0 bg-surface-1 lg:hidden">
      <header className="flex h-14 items-center gap-1 pr-[11px] pl-5">
        <PageLink className="flex min-w-0 flex-1 items-center gap-1.5" url="/">
          <Wordmark className="shrink-0" />
          <span
            className="lockup shrink-0 text-muted-foreground"
            style={{ fontVariationSettings: fontWeights.normal }}
          >
            Docs
          </span>
        </PageLink>
        <Button
          aria-label="Search documentation"
          className="shrink-0 text-muted-foreground"
          onClick={onSearch}
          size="icon"
          variant="ghost"
        >
          <Search size={18} />
        </Button>
        <Button
          aria-label="Open navigation"
          className="shrink-0 text-muted-foreground"
          onClick={onMenu}
          size="icon"
          variant="ghost"
        >
          <Menu size={18} />
        </Button>
      </header>
      <div className="px-5 pb-2">
        <SectionTabs tree={tree} />
      </div>
    </div>
  );
}

// Below lg the page list opens as a sheet from the right: the lockup and a
// close control, search, the section's pages, then the theme and the way
// into the app.
function MobileSheet({
  appUrl,
  onClose,
  onSearch,
  open,
  tree,
}: {
  appUrl: string;
  onClose: () => void;
  onSearch: () => void;
  open: boolean;
  tree: PageTree.Root;
}) {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const section = sectionFor(tree, pathname);
  useEffect(onClose, [pathname]);
  return (
    <Sheet onOpenChange={(next) => !next && onClose()} open={open}>
      <SheetContent
        className="w-full max-w-none gap-0 rounded-l-3xl border-0! bg-surface-1 p-0 text-foreground shadow-surface-5 data-[side=right]:w-[300px] lg:hidden"
        showCloseButton={false}
        side="right"
      >
        <SheetTitle className="sr-only">Navigation</SheetTitle>
        <div className="flex h-14 shrink-0 items-center pr-2 pl-4">
          <Wordmark className="flex-1" />
          <SheetClose
            render={
              <Button
                aria-label="Close navigation"
                className="text-muted-foreground"
                size="icon"
                variant="ghost"
              />
            }
          >
            <X size={18} />
          </SheetClose>
        </div>
        <div className="shrink-0 px-3 pb-2">
          <SearchTrigger
            onOpen={() => {
              onClose();
              onSearch();
            }}
          />
        </div>
        <ShapeProvider defaultShape="rounded">
          <ScrollArea
            className="min-h-0 flex-1"
            viewportClassName="scroll-fade"
          >
            <nav
              aria-label="Documentation"
              className="px-3 pt-1 pb-6 [&_[data-sidebar=menu-badge]]:top-3 [&_[data-sidebar=menu-button]]:h-11 [&_[data-sidebar=menu-sub-button]]:h-11"
              onClickCapture={(event) => {
                if (
                  event.target instanceof Element &&
                  event.target.closest("a")
                )
                  onClose();
              }}
            >
              {section ? (
                <SectionRows pathname={pathname} section={section} />
              ) : null}
            </nav>
          </ScrollArea>
        </ShapeProvider>
        <div className="flex shrink-0 flex-col gap-3 p-3">
          <div className="flex flex-col">
            <Button
              className="h-11 w-full justify-start pl-3 text-muted-foreground hover:text-foreground"
              render={<a href={supportHref} />}
              variant="ghost"
            >
              <span className="inline-flex items-center gap-1.5">
                <CircleHelp size={14} />
                Support
              </span>
            </Button>
            <Button
              className="h-11 w-full justify-start pl-3 text-muted-foreground hover:text-foreground"
              render={
                <a
                  href="https://github.com/preprocess"
                  rel="noopener"
                  target="_blank"
                />
              }
              variant="ghost"
            >
              <span className="inline-flex items-center gap-1.5">
                <GitHubMark className="size-3.5" />
                GitHub
              </span>
            </Button>
          </div>
          <ThemeTabs />
          <OpenApp appUrl={appUrl} className="h-11 w-full rounded-full" />
        </div>
      </SheetContent>
    </Sheet>
  );
}

export function DocsShell({
  tree,
  appUrl,
  markdown,
  statusUrl,
  toc = [],
  children,
}: {
  tree: PageTree.Root;
  appUrl: string;
  markdown?: string;
  statusUrl: string | null;
  title?: string;
  toc?: TOCItemType[];
  children: ReactNode;
}) {
  const router = useRouter();
  const location = useRouterState({ select: (s) => s.location });
  useEffect(() => {
    const target = movedAnchors[location.pathname]?.[location.hash];
    if (target) void router.navigate({ href: target, replace: true });
  }, [location.hash, location.pathname, router]);
  const [searchOpen, setSearchOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "k" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        setSearchOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const openSearch = () => setSearchOpen(true);
  const context = useMemo(
    () => ({ markdown, statusUrl }),
    [markdown, statusUrl],
  );

  return (
    <DocsContext value={context}>
      <SurfaceProvider value={1}>
        <ScrollArea
          className="h-svh bg-surface-1"
          ref={(root) => {
            root
              ?.querySelector('[data-slot="scroll-area-viewport"]')
              ?.setAttribute("data-scroll-restoration-id", "docs-content");
          }}
        >
          <div className="flex min-h-svh flex-col">
            <TopBar appUrl={appUrl} tree={tree} />
            <MobileHeader
              onMenu={() => setMenuOpen(true)}
              onSearch={openSearch}
              tree={tree}
            />
            <SidebarProvider
              className="mx-auto min-h-0 w-full max-w-[1712px] flex-1"
              mobileBreakpoint={1024}
              persist={false}
              shortcut={null}
            >
              <ShapeProvider defaultShape="rounded">
                <Sidebar
                  bordered={false}
                  className="top-16 h-[calc(100svh-4rem)] max-lg:hidden"
                  collapsible="none"
                  rail={false}
                  style={{ width: "16rem" }}
                >
                  <ScrollArea
                    className="min-h-0 flex-1"
                    viewportClassName="scroll-fade"
                  >
                    <SidebarRows onSearch={openSearch} tree={tree} />
                  </ScrollArea>
                </Sidebar>
              </ShapeProvider>
              <SidebarInset className="min-h-0 bg-surface-1">
                <TOCProvider toc={toc}>{children}</TOCProvider>
              </SidebarInset>
            </SidebarProvider>
            <SiteFooter />
          </div>
        </ScrollArea>
        <MobileSheet
          appUrl={appUrl}
          onClose={() => setMenuOpen(false)}
          onSearch={openSearch}
          open={menuOpen}
          tree={tree}
        />
        <DocsSearch
          onOpenChange={setSearchOpen}
          open={searchOpen}
          tree={tree}
        />
      </SurfaceProvider>
    </DocsContext>
  );
}
