// The Cases list, ported from apps/app/src/features/agent-cases/case-inbox.tsx
// (58ed096) with the same Fluid components, minus the agent-scoped variant,
// the Add case button and the empty-state illustration. Changes are limited
// to the data source (a TanStack DB collection fed by shared/feed.ts) and the
// benchmark's data-bench hooks.
import { Badge } from "@preprocess/ui/components/badge";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@preprocess/ui/components/context-menu";
import {
  DropdownContent,
  DropdownLabel,
  DropdownMenu,
  DropdownSeparator,
  DropdownTrigger,
} from "@preprocess/ui/components/dropdown";
import { FluidHoverHighlight } from "@preprocess/ui/components/fluid-hover-highlight";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
} from "@preprocess/ui/components/select";
import { MenuItem } from "@preprocess/ui/components/menu-item";
import { ScrollArea } from "@preprocess/ui/components/scroll-area";
import { Tooltip } from "@preprocess/ui/components/tooltip";
import {
  useFluidHover,
  useRegisterFluidHoverItem,
} from "@preprocess/ui/hooks/use-fluid-hover";
import { Tabs, TabsItem } from "@preprocess/ui/components/tabs";
import { fontWeights } from "@preprocess/ui/lib/font-weight";
import {
  OrbitSparkle,
  ChevronRightIcon,
  SlidersHorizontal,
  TriangleAlertIcon,
  Users,
} from "@preprocess/ui/lib/icons";
import { ShapeProvider, useShape } from "@preprocess/ui/lib/shape-context";
import { SizeProvider } from "@preprocess/ui/lib/size-context";
import { cn } from "@preprocess/ui/lib/utils";
import { Link, useNavigate } from "@tanstack/react-router";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  memo,
  useCallback,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import {
  awaitingPhrase,
  caseDisplayId,
  caseTitle,
  formatCost,
  formatDate,
  isCaseStatus,
  needsAssignmentPhrase,
  type Case,
} from "../../shared/case";
import { markRowsPainted, timed } from "../../shared/bench-hooks";
import { LIST_OPTIONS } from "../../shared/feed";
import {
  caseListPage,
  entrySize,
  listEntries,
  LIST_PADDING,
  type CaseListPage,
} from "../../shared/list";
import {
  AWAITING_NONE,
  CASES_GROUPINGS,
  DEFAULT_CASES_SEARCH,
  GROUPING_LABEL,
  renderKey,
  UNASSIGNED_ANY,
  VIEW_LABEL,
  VIEW_ORDER,
  type CasesEnvironment,
  type CasesGrouping,
  type CasesInboxSearch,
  type CasesView,
} from "../../shared/search";
import { AssigneeStack, NeedsAssignmentTag } from "./components/assignee-stack";
import { CaseStatusIcon } from "./components/case-status-icon";
import {
  FilterChips,
  FilterMenu,
  type FilterFacetDef,
} from "./components/list-controls";
import { PageHeader, PageTitle } from "./components/page-header";
import { SearchField } from "./components/search-field";
import { Toolbar, ToolbarButton } from "./components/toolbar";
import { useHotkeys } from "./components/use-hotkeys";

const countFormat = new Intl.NumberFormat("en");

function assignmentChip(selected: readonly string[]): {
  lead: string;
  values: string;
} {
  const groups = selected.filter((value) => value !== UNASSIGNED_ANY);
  if (groups.length === 0) {
    return { lead: "Needs", values: selected.length > 0 ? "assignment" : "" };
  }
  const anyToo = selected.includes(UNASSIGNED_ANY);
  return {
    lead:
      groups.length > 1 || anyToo
        ? "Needs assignment from one of"
        : "Needs assignment from",
    values: [...(anyToo ? ["any group"] : []), ...groups].join(", "),
  };
}

function awaitingLabel(value: string) {
  return value === AWAITING_NONE ? "No one" : value;
}

function countLabel(count: number) {
  return new Intl.NumberFormat().format(count);
}

const caseCountLabel = (count: number) =>
  `${countLabel(count)} ${count === 1 ? "case" : "cases"}`;

function CaseFilterMenu({
  page,
  search,
  onChange,
  toolbarIndex,
}: Readonly<{
  page: CaseListPage;
  search: CasesInboxSearch;
  onChange: (patch: Partial<CasesInboxSearch>) => void;
  toolbarIndex: number;
}>) {
  const { counts } = page;
  return (
    <FilterMenu
      countLabel={caseCountLabel}
      toolbarIndex={toolbarIndex}
      facets={(
        [
          {
            key: "agent",
            label: "Agent",
            icon: OrbitSparkle,
            options: page.agents.map((agent) => ({
              value: agent,
              label: agent,
              count: counts.agent[agent] ?? 0,
            })),
            selected: search.agent,
            onChange: (agent) => onChange({ agent }),
          },
          {
            key: "awaiting",
            label: "Awaiting",
            icon: Users,
            options: page.awaitingOptions.map((value) => ({
              value,
              label: awaitingLabel(value),
              count: counts.awaiting[value] ?? 0,
            })),
            selected: search.awaiting,
            onChange: (awaiting) => onChange({ awaiting }),
          },
          {
            key: "assignment",
            label: "Needs assignment",
            icon: TriangleAlertIcon,
            options: page.assignmentOptions.map((value) => ({
              value,
              label: value === UNASSIGNED_ANY ? "Any group" : value,
              count: counts.unassigned[value] ?? 0,
            })),
            selected: search.unassigned,
            onChange: (unassigned) => onChange({ unassigned }),
          },
        ] satisfies FilterFacetDef[]
      ).filter((facet) => facet.options.length > 0)}
    />
  );
}

function DisplayMenu({
  search,
  onChange,
  toolbarIndex,
}: Readonly<{
  search: CasesInboxSearch;
  onChange: (patch: Partial<CasesInboxSearch>) => void;
  toolbarIndex: number;
}>) {
  const [open, setOpen] = useState(false);
  const orderings = [
    { label: "Last updated", sort: "updatedAt", dir: "desc" },
    { label: "Oldest update", sort: "updatedAt", dir: "asc" },
    { label: "Newest", sort: "createdAt", dir: "desc" },
    { label: "Oldest", sort: "createdAt", dir: "asc" },
  ] as const;
  const groupings = CASES_GROUPINGS;
  const orderingStart = groupings.length + 1;
  const customized =
    search.group !== DEFAULT_CASES_SEARCH.group ||
    search.sort !== DEFAULT_CASES_SEARCH.sort ||
    search.dir !== DEFAULT_CASES_SEARCH.dir;
  const checkedIndices = [
    groupings.indexOf(search.group),
    orderingStart +
      orderings.findIndex(
        (item) => item.sort === search.sort && item.dir === search.dir,
      ),
  ];

  return (
    <DropdownMenu onOpenChange={setOpen} open={open} size="default">
      <Tooltip content="Display" side="bottom">
        <DropdownTrigger
          aria-label="Display options"
          data-bench="display-trigger"
          render={
            <ToolbarButton active={open || customized} index={toolbarIndex} />
          }
        >
          <SlidersHorizontal aria-hidden="true" />
        </DropdownTrigger>
      </Tooltip>
      <DropdownContent
        align="end"
        checkedIndices={checkedIndices}
        className="w-48"
      >
        <DropdownLabel>Grouping</DropdownLabel>
        {groupings.map((group, row) => (
          <MenuItem
            checked={search.group === group}
            data-bench="grouping"
            data-value={group}
            index={row}
            key={group}
            label={GROUPING_LABEL[group]}
            onSelect={() => onChange({ group })}
          />
        ))}
        <DropdownSeparator />
        <DropdownLabel>Ordering</DropdownLabel>
        {orderings.map((item, row) => (
          <MenuItem
            checked={item.sort === search.sort && item.dir === search.dir}
            index={orderingStart + row}
            key={item.label}
            label={item.label}
            onSelect={() => onChange({ sort: item.sort, dir: item.dir })}
          />
        ))}
      </DropdownContent>
    </DropdownMenu>
  );
}

const ENVIRONMENT_LABEL: Record<CasesEnvironment, string> = {
  production: "Production",
  previews: "Previews",
};

function CaseEnvironmentSelect({
  value,
  onChange,
}: Readonly<{
  value: CasesEnvironment;
  onChange: (env: CasesEnvironment) => void;
}>) {
  return (
    <SizeProvider size="compact">
      <Select
        onValueChange={(next) =>
          onChange(next === "previews" ? "previews" : "production")
        }
        value={value}
      >
        <SelectTrigger aria-label="Environment" className="w-32" />
        <SelectContent>
          {(["production", "previews"] as const).map((env, index) => (
            <SelectItem index={index} key={env} value={env}>
              {ENVIRONMENT_LABEL[env]}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </SizeProvider>
  );
}

function CaseFilterChips({
  search,
  onChange,
}: Readonly<{
  search: CasesInboxSearch;
  onChange: (patch: Partial<CasesInboxSearch>) => void;
}>) {
  return (
    <FilterChips
      chips={[
        {
          key: "status",
          label: "Status",
          lead: search.status.length > 1 ? "Status is one of" : "Status is",
          values: search.status.join(", "),
          onClear: () => onChange({ status: [] }),
        },
        {
          key: "agent",
          label: "Agent",
          lead: search.agent.length > 1 ? "Agent is one of" : "Agent is",
          values: search.agent.join(", "),
          onClear: () => onChange({ agent: [] }),
        },
        {
          key: "awaiting",
          label: "Awaiting",
          lead: search.awaiting.length > 1 ? "Awaiting one of" : "Awaiting",
          values: search.awaiting
            .map((value) => (value === AWAITING_NONE ? "no one" : value))
            .join(", "),
          onClear: () => onChange({ awaiting: [] }),
        },
        {
          key: "assignment",
          label: "Needs assignment",
          ...assignmentChip(search.unassigned),
          onClear: () => onChange({ unassigned: [] }),
        },
      ]}
      onClearAll={() =>
        onChange({ status: [], agent: [], awaiting: [], unassigned: [] })
      }
    />
  );
}

function AwaitingTag({ groups }: Readonly<{ groups: readonly string[] }>) {
  const phrase = awaitingPhrase(groups);
  if (!phrase) return null;
  return (
    <Tooltip content={phrase} side="top">
      <Badge
        className="max-w-56 shrink-0 [&>span]:min-w-0 [&>span]:truncate [&>span]:[text-box:normal]"
        size="sm"
      >
        {phrase}
      </Badge>
    </Tooltip>
  );
}

function CaseRow({
  item,
  index,
  registerItem,
  showStatus,
}: Readonly<{
  item: Case;
  index: number;
  registerItem: (index: number, element: HTMLElement | null) => void;
  showStatus: boolean;
}>) {
  const ref = useRef<HTMLAnchorElement>(null);
  useRegisterFluidHoverItem(registerItem, index, ref);
  const shape = useShape();

  return (
    <ContextMenu>
      <ContextMenuTrigger
        render={
          <Link
            className={cn(
              "relative flex h-10 min-w-0 items-center gap-3 px-3 text-body outline-none focus-visible:ring-1 focus-visible:ring-(--focus-ring)",
              shape.item,
            )}
            data-bench="row"
            data-case-row={index}
            data-id={item.id}
            params={{ caseId: item.id }}
            preload={false}
            ref={ref}
            to="/case/$caseId"
          />
        }
      >
        {showStatus ? <CaseStatusIcon status={item.status} /> : null}
        <span
          className="w-28 shrink-0 truncate text-caption text-muted-foreground tabular-nums"
          title={caseDisplayId(item)}
        >
          {caseDisplayId(item)}
        </span>
        <span className="flex min-w-0 flex-1 items-center gap-2.5">
          <span
            className="min-w-0 truncate text-foreground"
            style={{ fontVariationSettings: fontWeights.semibold }}
          >
            {caseTitle(item)}
          </span>
          {item.previewBranch ? (
            <Badge className="shrink-0" color="gray" size="sm">
              {item.previewBranch}
            </Badge>
          ) : null}
          <span className="shrink-0 text-caption text-muted-foreground">
            {item.agentId}
          </span>
        </span>
        <AwaitingTag groups={item.awaiting} />
        <NeedsAssignmentTag item={item} />
        <AssigneeStack assignees={item.assignees} />
        <Tooltip content="Cost so far" side="top">
          <span className="w-14 shrink-0 text-right text-caption text-muted-foreground tabular-nums">
            {formatCost(item.costCents)}
          </span>
        </Tooltip>
        <time
          className="w-12 shrink-0 text-right text-caption text-muted-foreground tabular-nums"
          dateTime={item.updatedAt}
        >
          {formatDate(item.updatedAt)}
        </time>
      </ContextMenuTrigger>
      <ContextMenuContent className="min-w-44">
        <ContextMenuItem
          onClick={() =>
            window.open(`/case/${item.id}`, "_blank", "noopener,noreferrer")
          }
        >
          Open in new tab
        </ContextMenuItem>
        <ContextMenuItem
          onClick={() => void navigator.clipboard?.writeText(item.id)}
        >
          Copy case ID
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

// Benchmark variants (?rows=): "tuned" memoizes the app's CaseRow, so a
// scroll re-renders only rows that enter (main.tsx also keeps the parsed
// search stable); "lean" is tuned and also drops each row's ContextMenu and
// Tooltips for title attributes, the row the Effect UI spike draws. Without
// the parameter the row is the app's.
const ROWS_MODE = new URLSearchParams(location.search).get("rows");
// ?defer=0 renders the list in the same pass as the controls, without
// useDeferredValue, which the live feed can keep from committing.
const DEFER_LIST = new URLSearchParams(location.search).get("defer") !== "0";

const LeanCaseRow = memo(function LeanCaseRow({
  item,
  index,
  registerItem,
  showStatus,
}: Readonly<{
  item: Case;
  index: number;
  registerItem: (index: number, element: HTMLElement | null) => void;
  showStatus: boolean;
}>) {
  const ref = useRef<HTMLAnchorElement>(null);
  useRegisterFluidHoverItem(registerItem, index, ref);
  const shape = useShape();
  const awaiting = awaitingPhrase(item.awaiting);
  const needs = needsAssignmentPhrase(item);
  return (
    <Link
      className={cn(
        "relative flex h-10 min-w-0 items-center gap-3 px-3 text-body outline-none focus-visible:ring-1 focus-visible:ring-(--focus-ring)",
        shape.item,
      )}
      data-bench="row"
      data-case-row={index}
      data-id={item.id}
      params={{ caseId: item.id }}
      preload={false}
      ref={ref}
      to="/case/$caseId"
    >
      {showStatus ? <CaseStatusIcon status={item.status} /> : null}
      <span
        className="w-28 shrink-0 truncate text-caption text-muted-foreground tabular-nums"
        title={caseDisplayId(item)}
      >
        {caseDisplayId(item)}
      </span>
      <span className="flex min-w-0 flex-1 items-center gap-2.5">
        <span
          className="min-w-0 truncate text-foreground"
          style={{ fontVariationSettings: fontWeights.semibold }}
        >
          {caseTitle(item)}
        </span>
        {item.previewBranch ? (
          <Badge className="shrink-0" color="gray" size="sm">
            {item.previewBranch}
          </Badge>
        ) : null}
        <span className="shrink-0 text-caption text-muted-foreground">
          {item.agentId}
        </span>
      </span>
      {awaiting ? (
        <Badge
          className="max-w-56 shrink-0 [&>span]:min-w-0 [&>span]:truncate [&>span]:[text-box:normal]"
          size="sm"
          title={awaiting}
        >
          {awaiting}
        </Badge>
      ) : null}
      {needs ? (
        <Badge
          aria-label={`Needs assignment: ${needs}`}
          className="shrink-0"
          color="amber"
          size="sm"
          title={needs}
        >
          <span className="flex items-center gap-1">
            <TriangleAlertIcon aria-hidden="true" className="size-3" />
            <span>Needs assignment</span>
          </span>
        </Badge>
      ) : null}
      <AssigneeStack assignees={item.assignees} tooltip={false} />
      <span
        className="w-14 shrink-0 text-right text-caption text-muted-foreground tabular-nums"
        title="Cost so far"
      >
        {formatCost(item.costCents)}
      </span>
      <time
        className="w-12 shrink-0 text-right text-caption text-muted-foreground tabular-nums"
        dateTime={item.updatedAt}
      >
        {formatDate(item.updatedAt)}
      </time>
    </Link>
  );
});

const Row =
  ROWS_MODE === "lean"
    ? LeanCaseRow
    : ROWS_MODE === "tuned"
      ? memo(CaseRow)
      : CaseRow;

function GroupHeader({
  groupKey,
  grouping,
  total,
  collapsed,
  onToggle,
}: Readonly<{
  groupKey: string;
  grouping: CasesGrouping;
  total: number;
  collapsed: boolean;
  onToggle: () => void;
}>) {
  const shape = useShape();
  return (
    <button
      aria-expanded={!collapsed}
      aria-label={`${collapsed ? "Expand" : "Collapse"} ${groupKey}`}
      className={cn(
        "group/header flex h-9 w-full cursor-pointer items-center gap-2 bg-accent px-3 text-left text-body outline-none transition-colors duration-80 hover:bg-[color-mix(in_oklab,var(--accent),var(--foreground)_4%)] focus-visible:ring-1 focus-visible:ring-(--focus-ring)",
        shape.item,
      )}
      data-bench="group-header"
      data-key={groupKey}
      onClick={onToggle}
      type="button"
    >
      <ChevronRightIcon
        aria-hidden="true"
        className={cn(
          "-ml-1 size-3.5 shrink-0 text-muted-foreground transition-transform duration-150 group-hover/header:text-foreground",
          !collapsed && "rotate-90",
        )}
      />
      {grouping === "status" && isCaseStatus(groupKey) ? (
        <CaseStatusIcon status={groupKey} />
      ) : null}
      <span
        className="text-foreground"
        style={{ fontVariationSettings: fontWeights.semibold }}
      >
        {groupKey}
      </span>
      <span className="text-caption text-muted-foreground tabular-nums">
        {countLabel(total)}
      </span>
    </button>
  );
}

const collapsedGroupsMemory = new Map<CasesGrouping, ReadonlySet<string>>();

function useCollapsedGroups(grouping: CasesGrouping) {
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(
    () => collapsedGroupsMemory.get(grouping) ?? new Set(),
  );
  const [shownFor, setShownFor] = useState(grouping);
  if (shownFor !== grouping) {
    setShownFor(grouping);
    setCollapsed(collapsedGroupsMemory.get(grouping) ?? new Set());
  }
  const toggle = useCallback(
    (key: string) => {
      setCollapsed((current) => {
        const next = new Set(current);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        collapsedGroupsMemory.set(grouping, next);
        return next;
      });
    },
    [grouping],
  );
  return [collapsed, toggle] as const;
}

const CaseRows = memo(function CaseRows({
  rows,
  groups,
  search,
  collapsed,
  onToggleGroup,
  scrollElement,
}: Readonly<{
  rows: readonly Case[];
  groups: CaseListPage["groups"];
  search: CasesInboxSearch;
  collapsed: ReadonlySet<string>;
  onToggleGroup: (key: string) => void;
  scrollElement: HTMLElement | null;
}>) {
  const navigate = useNavigate();
  const containerRef = useRef<HTMLDivElement>(null);
  const hover = useFluidHover(containerRef);
  const { activeIndex, setActiveIndex } = hover;
  const shape = useShape();
  const { entries, shown } = useMemo(
    () => listEntries(rows, groups, search.group, collapsed),
    [rows, groups, search.group, collapsed],
  );
  const entryOfRow = useMemo(() => {
    const map: number[] = [];
    entries.forEach((entry, index) => {
      if (entry.kind === "row") map[entry.row] = index;
    });
    return map;
  }, [entries]);

  const virtualizer = useVirtualizer({
    count: entries.length,
    getScrollElement: () => scrollElement,
    estimateSize: (index) => entrySize(entries[index]),
    overscan: 12,
    initialRect: { width: 0, height: 1080 },
    paddingStart: LIST_PADDING,
    paddingEnd: LIST_PADDING,
  });
  const items = virtualizer.getVirtualItems();

  useEffect(() => {
    if (items.length > 0) markRowsPainted();
  }, [items.length]);

  const moveActive = (delta: number) => {
    if (shown.length === 0) return;
    const next =
      activeIndex === null
        ? 0
        : Math.min(Math.max(activeIndex + delta, 0), shown.length - 1);
    setActiveIndex(next);
    const entry = entryOfRow[next];
    if (entry !== undefined) virtualizer.scrollToIndex(entry);
  };

  const openActive = () => {
    const item = activeIndex === null ? undefined : shown[activeIndex];
    if (!item) return;
    void navigate({ to: "/case/$caseId", params: { caseId: item.id } });
  };

  useHotkeys({
    j: () => moveActive(1),
    k: () => moveActive(-1),
    ArrowDown: () => moveActive(1),
    ArrowUp: () => moveActive(-1),
    Enter: openActive,
    o: openActive,
  });

  return (
    <div
      className="relative mx-2"
      data-bench="list"
      data-rendered-key={renderKey(search, collapsed)}
      onMouseEnter={hover.handlers.onMouseEnter}
      onMouseLeave={hover.handlers.onMouseLeave}
      onMouseMove={hover.handlers.onMouseMove}
      ref={containerRef}
      style={{ height: virtualizer.getTotalSize() }}
    >
      <FluidHoverHighlight hover={hover} className={shape.bg} />
      {items.map((virtual) => {
        const entry = entries[virtual.index];
        if (!entry) return null;
        return (
          <div
            className="absolute inset-x-0 pb-1"
            key={entry.kind === "header" ? `group:${entry.key}` : entry.item.id}
            style={{ top: virtual.start, height: virtual.size }}
          >
            {entry.kind === "header" ? (
              <GroupHeader
                collapsed={entry.collapsed}
                groupKey={entry.key}
                grouping={search.group}
                onToggle={() => onToggleGroup(entry.key)}
                total={entry.total}
              />
            ) : (
              <Row
                index={entry.row}
                item={entry.item}
                registerItem={hover.registerItem}
                showStatus={search.group !== "status"}
              />
            )}
          </div>
        );
      })}
    </div>
  );
});

export function CaseInbox({
  cases,
  search,
  onSearchChange,
}: Readonly<{
  cases: readonly Case[];
  search: CasesInboxSearch;
  onSearchChange: (next: Partial<CasesInboxSearch>) => void;
}>) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [scrollElement, setScrollElement] = useState<HTMLElement | null>(null);
  const [collapsed, toggleGroup] = useCollapsedGroups(search.group);
  const deferredSearch = useDeferredValue(search);
  const listSearch = DEFER_LIST ? deferredSearch : search;
  const page = useMemo(
    () =>
      timed("list-compute", () =>
        caseListPage(cases, listSearch, collapsed, LIST_OPTIONS),
      ),
    [cases, listSearch, collapsed],
  );
  const hasCases = page.total > 0;

  useLayoutEffect(() => {
    const viewport =
      scrollRef.current?.querySelector<HTMLElement>(
        "[data-slot='scroll-area-viewport']",
      ) ?? null;
    if (viewport) viewport.dataset.bench = "viewport";
    setScrollElement(viewport);
  }, [hasCases]);

  const statusCounts = page.counts.status;
  const viewCount = (view: CasesView) =>
    view === "all"
      ? Object.values(statusCounts).reduce((total, n) => total + n, 0)
      : (statusCounts[VIEW_LABEL[view]] ?? 0);
  const statusTabs = (
    <Tabs
      aria-label="Case status"
      onSelect={(index) => onSearchChange({ view: VIEW_ORDER[index] ?? "all" })}
      selectedIndex={Math.max(0, VIEW_ORDER.indexOf(search.view))}
      size="compact"
    >
      {VIEW_ORDER.map((view, index) => (
        <TabsItem
          data-bench="tab"
          data-view={view}
          index={index}
          key={view}
          label={`${VIEW_LABEL[view]} ${countFormat.format(viewCount(view))}`}
        />
      ))}
    </Tabs>
  );
  const toolbar = (
    <div className="flex items-center gap-2">
      <div className="hidden md:block">{statusTabs}</div>
      <Toolbar label="Case options">
        <CaseFilterMenu
          onChange={onSearchChange}
          page={page}
          search={search}
          toolbarIndex={0}
        />
        <DisplayMenu
          onChange={onSearchChange}
          search={search}
          toolbarIndex={1}
        />
      </Toolbar>
    </div>
  );

  return (
    <div
      className="flex h-full min-h-0 w-full flex-1 flex-col overflow-hidden"
      data-testid="case-inbox"
    >
      <PageHeader trailing={toolbar}>
        <PageTitle id="cases-title">Cases</PageTitle>
        <div className="hidden min-w-0 items-center gap-3 md:flex">
          <CaseEnvironmentSelect
            onChange={(env) => onSearchChange({ env })}
            value={search.env}
          />
          <SearchField
            className="w-64"
            label="Search cases"
            onChange={(q) => onSearchChange({ q })}
            placeholder="Search cases"
            value={search.q}
          />
        </div>
      </PageHeader>
      <CaseFilterChips onChange={onSearchChange} search={search} />
      <div className="relative flex min-h-0 flex-1 flex-col">
        {hasCases ? (
          <ScrollArea
            aria-labelledby="cases-title"
            className="min-h-0 flex-1"
            ref={scrollRef}
            viewportClassName="scroll-fade"
          >
            <ShapeProvider defaultShape="rounded">
              <CaseRows
                collapsed={collapsed}
                groups={page.groups}
                onToggleGroup={toggleGroup}
                rows={page.rows}
                scrollElement={scrollElement}
                search={listSearch}
              />
            </ShapeProvider>
          </ScrollArea>
        ) : (
          <p
            className="p-6 text-body text-muted-foreground"
            data-bench="list"
            data-rendered-key={renderKey(listSearch, collapsed)}
          >
            No cases match.
          </p>
        )}
      </div>
    </div>
  );
}
