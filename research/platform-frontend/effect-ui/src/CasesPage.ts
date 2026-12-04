// The Cases list, the Effect UI way: one component whose props are its route
// (the URL holds the whole search, as in fixtures/pages/search/SearchPage.ts),
// whose rows come from the LiveCases stream query, and whose Model holds only
// what the URL doesn't: collapsed groups, the highlighted row and which popup
// is open. Kit components draw the controls; ./views.ts draws the Fluid look.
import { Effect, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Head, Mount, Router, UiSchema } from "effect/ui";
import { Html, HtmlSubscription } from "effect/ui/html";
import {
  Menu,
  ScrollArea,
  Select,
  Tabs,
  Tooltip,
  VirtualList,
  VirtualListScrollTarget,
  VirtualListScrollTo,
} from "effect/ui/kit";

import { markRowsPainted, timed } from "../../shared/bench-hooks";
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
import { LIST_OPTIONS } from "../../shared/feed";
import {
  caseListPage,
  entrySize,
  listEntries,
  ROW_HEIGHT,
  type CaseListPage,
  type ListEntry,
} from "../../shared/list";
import {
  AWAITING_NONE,
  CASES_GROUPINGS,
  CASES_VIEWS,
  GROUPING_LABEL,
  renderKey,
  UNASSIGNED_ANY,
  VIEW_LABEL,
  VIEW_ORDER,
  type CasesGrouping,
  type CasesInboxSearch,
  type CasesView,
} from "../../shared/search";
import * as Glyphs from "./glyphs";
import { LiveCases, type CaseRows } from "./live-cases";
import { AppRoute } from "./routes";
import {
  AvatarStack,
  Badge,
  Icon,
  MarbleDefs,
  MEDIUM,
  StatusIcon,
  type,
} from "./views";

const AppNavigation = Router.navigable(AppRoute);
const CasesRoute = AppRoute.subset(["Cases"]);
type CasesRoute = typeof CasesRoute.Type;
type RouteSearch = CasesRoute["search"];

const Facet = Schema.Literals(["agent", "awaiting", "assignment"]);
type Facet = typeof Facet.Type;
const Popup = Schema.Literals(["none", "filter", "display", "env"]);
const Tip = Schema.NullOr(Schema.Literals(["filter", "display"]));

export const CasesPageMessage = UiSchema.TaggedEnum({
  SelectedView: { view: Schema.String },
  UpdatedSearch: { text: Schema.String },
  PickedEnv: { env: Schema.String },
  RequestedPopup: { popup: Popup },
  RequestedFacet: { facet: Schema.NullOr(Facet) },
  RequestedTip: { tip: Tip },
  PickedFilter: { facet: Facet, value: Schema.String, checked: Schema.Boolean },
  PickedDisplay: { value: Schema.String },
  ClearedFilter: {
    facet: Schema.Literals(["status", "agent", "awaiting", "assignment"]),
  },
  ClearedFilters: {},
  ToggledGroup: { key: Schema.String },
  HoveredRow: { row: Schema.Number },
  LeftList: {},
  PressedMove: { delta: Schema.Number },
  PressedOpen: {},
});
type CasesPageMessage = typeof CasesPageMessage.Type;
type H = Html.H<CasesPageMessage>;

const Keys = Schema.Array(Schema.String);

const CasesPageModel = Schema.Struct({
  // Collapsed group keys per grouping, as the app remembers them.
  collapsed: Schema.Struct({ status: Keys, agent: Keys, none: Keys }),
  // The highlighted row (hover, j/k), an index into the shown rows.
  active: Schema.NullOr(Schema.Number),
  // The highlight appears in place rather than gliding from the last row.
  snap: Schema.Boolean,
  scrollTo: Schema.NullOr(VirtualListScrollTo),
  popup: Popup,
  facet: Schema.NullOr(Facet),
  tip: Tip,
});

// ─── The list, derived from the rows and the search ────────────────────────

const toSearch = (search: RouteSearch): CasesInboxSearch => ({
  env: search.env,
  view: search.view,
  group: search.group,
  q: search.q ?? "",
  agent: search.agent ?? [],
  status: search.status ?? [],
  awaiting: search.awaiting ?? [],
  unassigned: search.unassigned ?? [],
  sort: search.sort,
  dir: search.dir,
});

type Derived = {
  readonly key: string;
  readonly page: CaseListPage;
  readonly entries: readonly ListEntry[];
  readonly shown: readonly Case[];
  readonly sizes: readonly number[];
  readonly offsets: readonly number[];
  readonly entryOfRow: readonly number[];
};

// Memoized on unchanged inputs (CONTRACT.md allows it): the same rows map and
// the same search and collapsed groups give the same list, so a hover or a
// popup opening doesn't run the list again. React's useMemo does the same.
let rowsOf: { map: CaseRows; rows: readonly Case[] } | undefined;
let last: { rows: readonly Case[]; key: string; derived: Derived } | undefined;

function derive(
  map: CaseRows,
  search: CasesInboxSearch,
  collapsedKeys: readonly string[],
): Derived {
  if (rowsOf?.map !== map) rowsOf = { map, rows: Array.from(map.values()) };
  const rows = rowsOf.rows;
  const collapsed = new Set(collapsedKeys);
  const key = renderKey(search, collapsed);
  if (last && last.rows === rows && last.key === key) return last.derived;
  const page = timed("list-compute", () =>
    caseListPage(rows, search, collapsed, LIST_OPTIONS),
  );
  const { entries, shown } = listEntries(
    page.rows,
    page.groups,
    search.group,
    collapsed,
  );
  const sizes = entries.map(entrySize);
  const offsets: number[] = [];
  let top = 0;
  for (const size of sizes) {
    offsets.push(top);
    top += size;
  }
  const entryOfRow: number[] = [];
  entries.forEach((entry, index) => {
    if (entry.kind === "row") entryOfRow[entry.row] = index;
  });
  const derived = { key, page, entries, shown, sizes, offsets, entryOfRow };
  last = { rows, key, derived };
  return derived;
}

// ─── Look ──────────────────────────────────────────────────────────────────

const countFormat = new Intl.NumberFormat("en");
const countLabel = (count: number) => countFormat.format(count);
const caseCountLabel = (count: number) =>
  countLabel(count) + (count === 1 ? " case" : " cases");

const POPUP =
  "popup-enter flex origin-(--transform-origin) flex-col overflow-hidden rounded-3xl bg-surface-3 shadow-surface-3";
const POPUP_LIST =
  "relative flex max-h-[min(480px,var(--available-height))] flex-col gap-1 overflow-y-auto p-1";
const MENU_ITEM =
  "relative flex h-8 shrink-0 cursor-pointer select-none items-center gap-2 rounded-[20px] px-2.5 text-muted-foreground outline-none transition-colors duration-80 data-highlighted:bg-hover data-highlighted:text-foreground data-checked:text-foreground data-popup-open:bg-hover " +
  type.body;
const MENU_LABEL = "px-2.5 pt-1.5 pb-0.5 text-muted-foreground " + type.caption;
const TOOLBAR_BUTTON =
  "relative z-10 flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-[20px] text-muted-foreground outline-none transition-colors duration-80 hover:bg-hover hover:text-foreground focus-visible:ring-1 focus-visible:ring-(--focus-ring) data-popup-open:bg-active data-popup-open:text-foreground";
const TIP =
  "popup-enter rounded-lg bg-surface-3 px-2 py-1 text-foreground shadow-surface-3 " +
  type.caption;
const ROW =
  "relative flex h-10 min-w-0 items-center gap-3 rounded-lg px-3 outline-none focus-visible:ring-1 focus-visible:ring-(--focus-ring) " +
  type.body;
const GROUP_HEADER =
  "group/header flex h-9 w-full cursor-pointer items-center gap-2 rounded-lg bg-accent px-3 text-left outline-none transition-colors duration-80 hover:bg-[color-mix(in_oklab,var(--accent),var(--foreground)_4%)] focus-visible:ring-1 focus-visible:ring-(--focus-ring) " +
  type.body;
const CAPTION_MUTED = "text-muted-foreground " + type.caption;

const MarkRowsPainted = Mount.make("MarkRowsPainted", {}, () =>
  Effect.sync(markRowsPainted).pipe(Effect.andThen(Effect.never)),
);

// ─── Rows (h.lazy: rebuilt only when their arguments change) ───────────────

const caseRow = (h: H, item: Case, row: number, showStatus: boolean) => {
  const awaiting = awaitingPhrase(item.awaiting);
  const needs = needsAssignmentPhrase(item);
  return h.a
    .class(ROW)
    .attrs({
      href: AppRoute.Case.href({ params: { id: item.id } }),
      "data-bench": "row",
      "data-case-row": String(row),
      "data-id": item.id,
    })
    .on("pointerenter", CasesPageMessage.HoveredRow({ row }))
    .children(
      showStatus ? StatusIcon(h, item.status) : null,
      h.span
        .class("w-28 shrink-0 truncate tabular-nums " + CAPTION_MUTED)
        .attr("title", caseDisplayId(item))
        .children(caseDisplayId(item)),
      h.span
        .class("flex min-w-0 flex-1 items-center gap-2.5")
        .children(
          h.span
            .class("min-w-0 truncate text-foreground")
            .style(MEDIUM)
            .children(caseTitle(item)),
          item.previewBranch
            ? Badge(h, "gray").children(item.previewBranch)
            : null,
          h.span.class("shrink-0 " + CAPTION_MUTED).children(item.agentId),
        ),
      awaiting
        ? Badge(h, "gray", "max-w-56")
            .attr("title", awaiting)
            .children(h.span.class("min-w-0 truncate").children(awaiting))
        : null,
      needs
        ? Badge(h, "amber")
            .attrs({ title: needs, "aria-label": "Needs assignment: " + needs })
            .children(Icon(h, Glyphs.Alert, "size-3"), "Needs assignment")
        : null,
      AvatarStack(h, item.assignees),
      h.span
        .class("w-14 shrink-0 text-right tabular-nums " + CAPTION_MUTED)
        .attr("title", "Cost so far")
        .children(formatCost(item.costCents)),
      h.time
        .class("w-12 shrink-0 text-right tabular-nums " + CAPTION_MUTED)
        .attr("datetime", item.updatedAt)
        .children(formatDate(item.updatedAt)),
    );
};

const groupHeader = (
  h: H,
  key: string,
  total: number,
  collapsed: boolean,
  grouping: CasesGrouping,
) =>
  h.button
    .class(GROUP_HEADER)
    .attrs({
      type: "button",
      "aria-expanded": collapsed ? "false" : "true",
      "aria-label": (collapsed ? "Expand " : "Collapse ") + key,
      "data-bench": "group-header",
      "data-key": key,
    })
    .on("click", CasesPageMessage.ToggledGroup({ key }))
    .children(
      Icon(
        h,
        Glyphs.ChevronRight,
        "-ml-1 size-3.5 shrink-0 text-muted-foreground transition-transform duration-150 group-hover/header:text-foreground" +
          (collapsed ? "" : " rotate-90"),
      ),
      grouping === "status" && isCaseStatus(key) ? StatusIcon(h, key) : null,
      h.span.class("text-foreground").style(MEDIUM).children(key),
      h.span.class("tabular-nums " + CAPTION_MUTED).children(countLabel(total)),
    );

// ─── Controls ──────────────────────────────────────────────────────────────

const ENV_ITEMS = [
  { value: "production", label: "Production" },
  { value: "previews", label: "Previews" },
];

const EnvironmentSelect = (h: H, env: string, open: boolean) =>
  Select(h, {
    props: {
      open,
      value: env,
      items: ENV_ITEMS,
      side: "bottom",
      align: "start",
      sideOffset: 4,
    },
    onEmit: {
      RequestedOpen: () => CasesPageMessage.RequestedPopup({ popup: "env" }),
      RequestedClose: () => CasesPageMessage.RequestedPopup({ popup: "none" }),
      Picked: ({ value }) => CasesPageMessage.PickedEnv({ env: String(value) }),
      Settled: () => undefined,
    },
    view: (select) =>
      h.div.children(
        select
          .trigger(
            h.button
              .class(
                "group inline-flex h-7 min-w-[128px] cursor-pointer items-center justify-between gap-1 rounded-lg border border-border bg-transparent px-2.5 text-foreground outline-none transition-all duration-80 hover:bg-hover focus-visible:ring-1 focus-visible:ring-(--focus-ring) data-popup-open:bg-active " +
                  type.bodyCompact,
              )
              .attr("aria-label", "Environment"),
          )
          .children(
            select.value(h.span.class("truncate")),
            select
              .icon(h.span.class("text-muted-foreground"))
              .children(Icon(h, Glyphs.ChevronDown, "size-3.5")),
          ),
        select.positioner(h.div.class("popover-reset")).children(
          select.popup(h.div.class(POPUP + " min-w-(--anchor-width)")).children(
            h.div.class(POPUP_LIST).children(
              ENV_ITEMS.map(({ value, label }) =>
                select
                  .item({ element: h.div.class(MENU_ITEM), value })
                  .children(
                    select.itemText(h.div.class("flex-1")).children(label),
                    select
                      .itemIndicator({
                        element: h.span.class("text-foreground"),
                        value,
                      })
                      ?.children(Icon(h, Glyphs.Check, "size-3.5")),
                  ),
              ),
            ),
          ),
        ),
      ),
  });

const SearchField = (h: H, q: string) =>
  h.label
    .class(
      "group/search flex h-7 w-64 cursor-text items-center gap-2 rounded-lg bg-hover px-2.5 transition-colors duration-80 hover:bg-active focus-within:bg-card focus-within:hover:bg-card",
    )
    .children(
      Icon(
        h,
        Glyphs.Search,
        "size-3.5 shrink-0 text-muted-foreground transition-colors duration-80 group-focus-within/search:text-foreground",
      ),
      h.input
        .class(
          "min-w-0 flex-1 rounded-none bg-transparent font-[inherit] text-foreground outline-none placeholder:text-muted-foreground " +
            type.bodyCompact,
        )
        .attrs({
          type: "text",
          "aria-label": "Search cases",
          placeholder: "Search cases",
          autocomplete: "off",
          spellcheck: "false",
          "data-bench": "search",
        })
        .value(q)
        .on("input", ({ value }) =>
          CasesPageMessage.UpdatedSearch({ text: value }),
        ),
      q
        ? h.button
            .class(
              "-mr-1 flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground outline-none hover:text-foreground",
            )
            .attrs({ type: "button", "aria-label": "Clear search" })
            .on("click", CasesPageMessage.UpdatedSearch({ text: "" }))
            .children(Icon(h, Glyphs.X, "size-3.5"))
        : null,
    );

const StatusTabs = (
  h: H,
  view: CasesView,
  counts: Readonly<Record<string, number>>,
) => {
  const count = (tab: CasesView) =>
    tab === "all"
      ? Object.values(counts).reduce((total, n) => total + n, 0)
      : (counts[VIEW_LABEL[tab]] ?? 0);
  return Tabs(h, {
    props: { value: view, tabs: VIEW_ORDER.map((value) => ({ value })) },
    onEmit: {
      Selected: ({ value }) => CasesPageMessage.SelectedView({ view: value }),
    },
    view: (tabs) =>
      tabs.root(h.div).children(
        tabs
          .list(
            h.div
              .class("relative flex select-none items-center gap-0.5")
              .attr("aria-label", "Case status"),
          )
          .children(
            tabs.indicator(
              h.span.class(
                "tab-indicator pointer-events-none absolute inset-y-0 left-0 rounded-[20px] bg-active",
              ),
            ),
            VIEW_ORDER.map((tab) => {
              const label = VIEW_LABEL[tab] + " " + countLabel(count(tab));
              return tabs
                .tab({
                  element: h.button
                    .class(
                      "relative z-10 flex h-7 cursor-pointer items-center rounded-[20px] px-2.5 text-muted-foreground outline-none transition-colors duration-80 hover:text-foreground focus-visible:ring-1 focus-visible:ring-(--focus-ring) data-active:text-foreground " +
                        type.bodyCompact,
                    )
                    .attrs({
                      type: "button",
                      "data-bench": "tab",
                      "data-view": tab,
                    }),
                  value: tab,
                })
                .children(
                  h.span.class("inline-grid whitespace-nowrap").children(
                    h.span
                      .class("invisible col-start-1 row-start-1")
                      .attr("aria-hidden", "true")
                      .style(MEDIUM)
                      .children(label),
                    h.span
                      .class("col-start-1 row-start-1")
                      .style(tab === view ? MEDIUM : {})
                      .children(label),
                  ),
                );
            }),
          ),
      ),
  });
};

type FacetDef = {
  readonly key: Facet;
  readonly label: string;
  readonly glyph: Glyphs.Glyph;
  readonly options: readonly {
    readonly value: string;
    readonly label: string;
    readonly count: number;
  }[];
  readonly selected: readonly string[];
};

const facetsOf = (
  page: CaseListPage,
  search: CasesInboxSearch,
): readonly FacetDef[] =>
  (
    [
      {
        key: "agent",
        label: "Agent",
        glyph: Glyphs.Orbit,
        options: page.agents.map((agent) => ({
          value: agent,
          label: agent,
          count: page.counts.agent[agent] ?? 0,
        })),
        selected: search.agent,
      },
      {
        key: "awaiting",
        label: "Awaiting",
        glyph: Glyphs.Users,
        options: page.awaitingOptions.map((value) => ({
          value,
          label: value === AWAITING_NONE ? "No one" : value,
          count: page.counts.awaiting[value] ?? 0,
        })),
        selected: search.awaiting,
      },
      {
        key: "assignment",
        label: "Needs assignment",
        glyph: Glyphs.Alert,
        options: page.assignmentOptions.map((value) => ({
          value,
          label: value === UNASSIGNED_ANY ? "Any group" : value,
          count: page.counts.unassigned[value] ?? 0,
        })),
        selected: search.unassigned,
      },
    ] satisfies FacetDef[]
  ).filter((facet) => facet.options.length > 0);

// Menu and Select emit more than this page handles; a handler that returns
// undefined ignores the event (Component.ts BoundEmitHandlers).
const IGNORED_MENU_EVENTS = {
  Highlighted: () => undefined,
  RequestedQuery: () => undefined,
  Settled: () => undefined,
};

const TOOLTIP_PROPS = { side: "bottom", sideOffset: 6, delay: 600 } as const;

const FilterMenu = (
  h: H,
  facets: readonly FacetDef[],
  model: typeof CasesPageModel.Type,
) => {
  const active = facets.some((facet) => facet.selected.length > 0);
  return Tooltip(h, {
    key: "filter-tip",
    props: { open: model.tip === "filter", ...TOOLTIP_PROPS },
    onEmit: {
      RequestedOpen: () => CasesPageMessage.RequestedTip({ tip: "filter" }),
      RequestedClose: () => CasesPageMessage.RequestedTip({ tip: null }),
    },
    view: (tip) =>
      Menu(h, {
        key: "filter",
        props: {
          open: model.popup === "filter",
          items: facets.map((facet) => ({
            value: facet.key,
            label: facet.label,
          })),
          side: "bottom",
          align: "end",
          sideOffset: 4,
        },
        onEmit: {
          ...IGNORED_MENU_EVENTS,
          Picked: () => undefined,
          RequestedOpen: () =>
            CasesPageMessage.RequestedPopup({ popup: "filter" }),
          RequestedClose: () =>
            CasesPageMessage.RequestedPopup({ popup: "none" }),
        },
        view: (menu) =>
          h.div.children(
            menu
              .trigger({
                element: tip.trigger(
                  h.button
                    .class(
                      TOOLBAR_BUTTON +
                        (active ? " bg-active text-foreground" : ""),
                    )
                    .attrs({
                      type: "button",
                      "aria-label": "Filter",
                      "data-bench": "filter-trigger",
                    }),
                ),
              })
              .children(Icon(h, Glyphs.Filter, "size-4")),
            tip
              .positioner(h.div.class("popover-reset"))
              .children(tip.popup(h.div.class(TIP)).children("Filter")),
            menu.positioner(h.div.class("popover-reset")).children(
              menu.popup(h.div.class(POPUP + " w-60")).children(
                h.div.class(POPUP_LIST).children(
                  facets.map((facet) =>
                    Menu(h, {
                      key: facet.key,
                      props: {
                        open: model.facet === facet.key,
                        parentItem: facet.key,
                        items: facet.options.map((option) => ({
                          value: option.value,
                          label: option.label,
                          checked: facet.selected.includes(option.value),
                        })),
                        side: "right",
                        align: "start",
                        sideOffset: 4,
                      },
                      onEmit: {
                        ...IGNORED_MENU_EVENTS,
                        RequestedOpen: () =>
                          CasesPageMessage.RequestedFacet({ facet: facet.key }),
                        RequestedClose: () =>
                          CasesPageMessage.RequestedFacet({ facet: null }),
                        Picked: ({ value, checked }) =>
                          CasesPageMessage.PickedFilter({
                            facet: facet.key,
                            value,
                            checked: checked === true,
                          }),
                      },
                      view: (sub) =>
                        h.div.children(
                          menu
                            .item({
                              element: sub.submenuTrigger(
                                h.div.class(MENU_ITEM).attrs({
                                  "data-bench": "filter-facet",
                                  "data-facet": facet.key,
                                }),
                              ),
                              value: facet.key,
                            })
                            .children(
                              Icon(h, facet.glyph, "size-3.5 shrink-0"),
                              h.span
                                .class("flex-1 truncate")
                                .children(facet.label),
                              facet.selected.length > 0
                                ? h.span
                                    .class("tabular-nums " + CAPTION_MUTED)
                                    .children(String(facet.selected.length))
                                : null,
                              Icon(
                                h,
                                Glyphs.ChevronRight,
                                "size-3.5 shrink-0 text-muted-foreground",
                              ),
                            ),
                          sub.positioner(h.div.class("popover-reset")).children(
                            sub.popup(h.div.class(POPUP + " w-60")).children(
                              h.div.class(POPUP_LIST).children(
                                facet.options.map((option) =>
                                  sub
                                    .checkboxItem({
                                      element: h.div.class(MENU_ITEM).attrs({
                                        "data-bench": "filter-option",
                                        "data-facet": facet.key,
                                        "data-value": option.value,
                                      }),
                                      value: option.value,
                                    })
                                    .children(
                                      h.span
                                        .class(
                                          "flex size-3.5 shrink-0 items-center justify-center",
                                        )
                                        .children(
                                          sub
                                            .checkboxItemIndicator({
                                              element:
                                                h.span.class("text-foreground"),
                                              value: option.value,
                                            })
                                            ?.children(
                                              Icon(h, Glyphs.Check, "size-3.5"),
                                            ),
                                        ),
                                      h.span
                                        .class("flex-1 truncate")
                                        .children(option.label),
                                      h.span
                                        .class("tabular-nums " + CAPTION_MUTED)
                                        .children(caseCountLabel(option.count)),
                                    ),
                                ),
                              ),
                            ),
                          ),
                        ),
                    }),
                  ),
                ),
              ),
            ),
          ),
      }),
  });
};

const ORDERINGS = [
  {
    value: "order:updatedAt:desc",
    label: "Last updated",
    sort: "updatedAt",
    dir: "desc",
  },
  {
    value: "order:updatedAt:asc",
    label: "Oldest update",
    sort: "updatedAt",
    dir: "asc",
  },
  {
    value: "order:createdAt:desc",
    label: "Newest",
    sort: "createdAt",
    dir: "desc",
  },
  {
    value: "order:createdAt:asc",
    label: "Oldest",
    sort: "createdAt",
    dir: "asc",
  },
] as const;

const DisplayMenu = (
  h: H,
  search: CasesInboxSearch,
  model: typeof CasesPageModel.Type,
) => {
  const customized =
    search.group !== "status" ||
    search.sort !== "updatedAt" ||
    search.dir !== "desc";
  return Tooltip(h, {
    key: "display-tip",
    props: { open: model.tip === "display", ...TOOLTIP_PROPS },
    onEmit: {
      RequestedOpen: () => CasesPageMessage.RequestedTip({ tip: "display" }),
      RequestedClose: () => CasesPageMessage.RequestedTip({ tip: null }),
    },
    view: (tip) =>
      Menu(h, {
        key: "display",
        props: {
          open: model.popup === "display",
          items: [
            ...CASES_GROUPINGS.map((group) => ({
              value: "group:" + group,
              label: GROUPING_LABEL[group],
              checked: search.group === group,
            })),
            ...ORDERINGS.map((item) => ({
              value: item.value,
              label: item.label,
              checked: item.sort === search.sort && item.dir === search.dir,
            })),
          ],
          side: "bottom",
          align: "end",
          sideOffset: 4,
        },
        onEmit: {
          ...IGNORED_MENU_EVENTS,
          RequestedOpen: () =>
            CasesPageMessage.RequestedPopup({ popup: "display" }),
          RequestedClose: () =>
            CasesPageMessage.RequestedPopup({ popup: "none" }),
          Picked: ({ value }) => CasesPageMessage.PickedDisplay({ value }),
        },
        view: (menu) => {
          const checkedItem = (
            value: string,
            label: string,
            bench: Record<string, string>,
          ) =>
            menu
              .checkboxItem({
                element: h.div.class(MENU_ITEM).attrs(bench),
                value,
              })
              .children(
                h.span.class("flex-1 truncate").children(label),
                menu
                  .checkboxItemIndicator({
                    element: h.span.class("text-foreground"),
                    value,
                  })
                  ?.children(Icon(h, Glyphs.Check, "size-3.5")),
              );
          return h.div.children(
            menu
              .trigger({
                element: tip.trigger(
                  h.button
                    .class(
                      TOOLBAR_BUTTON +
                        (customized ? " bg-active text-foreground" : ""),
                    )
                    .attrs({
                      type: "button",
                      "aria-label": "Display options",
                      "data-bench": "display-trigger",
                    }),
                ),
              })
              .children(Icon(h, Glyphs.Sliders, "size-4")),
            tip
              .positioner(h.div.class("popover-reset"))
              .children(tip.popup(h.div.class(TIP)).children("Display")),
            menu.positioner(h.div.class("popover-reset")).children(
              menu.popup(h.div.class(POPUP + " w-48")).children(
                h.div.class(POPUP_LIST).children(
                  h.div.class(MENU_LABEL).children("Grouping"),
                  CASES_GROUPINGS.map((group) =>
                    checkedItem("group:" + group, GROUPING_LABEL[group], {
                      "data-bench": "grouping",
                      "data-value": group,
                    }),
                  ),
                  menu.separator(h.div.class("mx-2.5 my-1 h-px bg-border")),
                  h.div.class(MENU_LABEL).children("Ordering"),
                  ORDERINGS.map((item) =>
                    checkedItem(item.value, item.label, {}),
                  ),
                ),
              ),
            ),
          );
        },
      }),
  });
};

const assignmentChip = (selected: readonly string[]) => {
  const groups = selected.filter((value) => value !== UNASSIGNED_ANY);
  if (groups.length === 0)
    return { lead: "Needs", values: selected.length > 0 ? "assignment" : "" };
  const anyToo = selected.includes(UNASSIGNED_ANY);
  return {
    lead:
      groups.length > 1 || anyToo
        ? "Needs assignment from one of"
        : "Needs assignment from",
    values: [...(anyToo ? ["any group"] : []), ...groups].join(", "),
  };
};

const FilterChips = (h: H, search: CasesInboxSearch) => {
  const chips = (
    [
      {
        key: "status",
        label: "Status",
        lead: search.status.length > 1 ? "Status is one of" : "Status is",
        values: search.status.join(", "),
      },
      {
        key: "agent",
        label: "Agent",
        lead: search.agent.length > 1 ? "Agent is one of" : "Agent is",
        values: search.agent.join(", "),
      },
      {
        key: "awaiting",
        label: "Awaiting",
        lead: search.awaiting.length > 1 ? "Awaiting one of" : "Awaiting",
        values: search.awaiting
          .map((value) => (value === AWAITING_NONE ? "no one" : value))
          .join(", "),
      },
      {
        key: "assignment",
        label: "Needs assignment",
        ...assignmentChip(search.unassigned),
      },
    ] as const
  ).filter((chip) => chip.values !== "");
  if (chips.length === 0) return null;
  return h.div
    .class("flex shrink-0 flex-wrap items-center gap-1.5 px-3 pt-2")
    .children(
      chips.map((chip) =>
        h.button
          .key(chip.key)
          .class(
            "flex h-6 max-w-full cursor-pointer items-center gap-1.5 rounded-[20px] bg-hover px-2.5 text-foreground transition-colors duration-80 hover:bg-active " +
              type.caption,
          )
          .attrs({
            type: "button",
            "aria-label": "Clear " + chip.label.toLowerCase() + " filter",
          })
          .on("click", CasesPageMessage.ClearedFilter({ facet: chip.key }))
          .children(
            h.span
              .class("flex min-w-0 items-center gap-1")
              .children(
                h.span.class("text-muted-foreground").children(chip.lead),
                h.span.class("max-w-64 truncate").children(chip.values),
              ),
            Icon(h, Glyphs.X, "size-3 shrink-0 text-muted-foreground"),
          ),
      ),
      chips.length > 1
        ? h.button
            .class(
              "h-6 cursor-pointer px-1.5 text-muted-foreground hover:text-foreground " +
                type.caption,
            )
            .attr("type", "button")
            .on("click", CasesPageMessage.ClearedFilters())
            .children("Clear all")
        : null,
    );
};

// ─── The page ──────────────────────────────────────────────────────────────

const collapsedOf = (
  model: typeof CasesPageModel.Type,
  grouping: CasesGrouping,
) => model.collapsed[grouping];

const clamp = (value: number, min: number, max: number) =>
  Math.min(Math.max(value, min), max);

export const CasesPage = Html.component({
  name: "CasesPage",
  props: Schema.Struct({ route: CasesRoute }),
  model: CasesPageModel,
  message: CasesPageMessage,
  queries: { cases: { query: LiveCases, args: () => ({}) } },
})
  .make({
    init: () => ({
      collapsed: { status: [], agent: [], none: [] },
      active: null,
      snap: true,
      scrollTo: null,
      popup: "none",
      facet: null,
      tip: null,
    }),
    update: ($, message) => {
      const route = $.props.route;
      const search = route.search;
      const current = () => {
        const result = $.queries.cases;
        return AsyncResult.isSuccess(result)
          ? derive(
              result.value,
              toSearch(search),
              collapsedOf($.model, search.group),
            )
          : undefined;
      };
      return CasesPageMessage.match(message, {
        SelectedView: ({ view }) => {
          const next = CASES_VIEWS.find((value) => value === view) ?? "all";
          return $.run(
            Router.patchSearch(AppRoute, route, { view: next }).pipe(
              Command.asNoop,
            ),
          );
        },
        UpdatedSearch: ({ text }) =>
          $.run(
            Router.patchSearch(AppRoute, route, { q: text || undefined }).pipe(
              Command.asNoop,
            ),
          ),
        PickedEnv: ({ env }) =>
          $.evolve({ popup: "none" }).run(
            Router.patchSearch(AppRoute, route, {
              env: env === "previews" ? "previews" : "production",
            }).pipe(Command.asNoop),
          ),
        RequestedPopup: ({ popup }) =>
          $.evolve({
            popup,
            facet: popup === "filter" ? $.model.facet : null,
            tip: null,
          }),
        RequestedFacet: ({ facet }) => $.evolve({ facet }),
        RequestedTip: ({ tip }) =>
          $.evolve({ tip: $.model.popup === "none" ? tip : null }),
        PickedFilter: ({ facet, value, checked }) => {
          const field = facet === "assignment" ? "unassigned" : facet;
          const selected = (search[field] ?? []).filter(
            (item) => item !== value,
          );
          const next = checked ? [...selected, value] : selected;
          return $.run(
            Router.patchSearch(AppRoute, route, {
              [field]: next.length > 0 ? next : undefined,
            }).pipe(Command.asNoop),
          );
        },
        PickedDisplay: ({ value }) => {
          const group = CASES_GROUPINGS.find(
            (item) => "group:" + item === value,
          );
          const order = ORDERINGS.find((item) => item.value === value);
          if (group)
            return $.run(
              Router.patchSearch(AppRoute, route, { group }).pipe(
                Command.asNoop,
              ),
            );
          if (order)
            return $.run(
              Router.patchSearch(AppRoute, route, {
                sort: order.sort,
                dir: order.dir,
              }).pipe(Command.asNoop),
            );
          return $.model;
        },
        ClearedFilter: ({ facet }) => {
          const field = facet === "assignment" ? "unassigned" : facet;
          return $.run(
            Router.patchSearch(AppRoute, route, { [field]: undefined }).pipe(
              Command.asNoop,
            ),
          );
        },
        ClearedFilters: () =>
          $.run(
            Router.patchSearch(AppRoute, route, {
              status: undefined,
              agent: undefined,
              awaiting: undefined,
              unassigned: undefined,
            }).pipe(Command.asNoop),
          ),
        ToggledGroup: ({ key }) => {
          const keys = collapsedOf($.model, search.group);
          const next = keys.includes(key)
            ? keys.filter((item) => item !== key)
            : [...keys, key];
          return $.evolve({
            collapsed: { ...$.model.collapsed, [search.group]: next },
          });
        },
        HoveredRow: ({ row }) =>
          $.model.active === row
            ? $.model
            : $.evolve({ active: row, snap: $.model.active === null }),
        LeftList: () => $.evolve({ active: null, snap: true }),
        PressedMove: ({ delta }) => {
          const list = current();
          if (!list || list.shown.length === 0) return $.model;
          const active = $.model.active;
          const next =
            active === null
              ? 0
              : clamp(active + delta, 0, list.shown.length - 1);
          const entry = list.entryOfRow[next] ?? 0;
          const id =
            typeof $.model.scrollTo?.id === "number"
              ? $.model.scrollTo.id + 1
              : 1;
          return $.evolve({
            active: next,
            snap: active === null,
            scrollTo: {
              target: VirtualListScrollTarget.Index({ index: entry }),
              align: "nearest",
              id,
            },
          });
        },
        PressedOpen: () => {
          const item =
            $.model.active === null
              ? undefined
              : current()?.shown[$.model.active];
          if (!item) return $.model;
          return $.run(
            AppNavigation.Case.push({ params: { id: item.id } }).pipe(
              Command.asNoop,
            ),
          );
        },
      });
    },
    subscriptions: () => [
      HtmlSubscription.keySequences([
        { key: "j", message: CasesPageMessage.PressedMove({ delta: 1 }) },
        { key: "k", message: CasesPageMessage.PressedMove({ delta: -1 }) },
        {
          key: "ArrowDown",
          message: CasesPageMessage.PressedMove({ delta: 1 }),
        },
        {
          key: "ArrowUp",
          message: CasesPageMessage.PressedMove({ delta: -1 }),
        },
        { key: "Enter", message: CasesPageMessage.PressedOpen() },
        { key: "o", message: CasesPageMessage.PressedOpen() },
      ]),
    ],
    head: () => [Head.title("Cases")],
    view: (h, model) => {
      const search = toSearch(h.props.route.search);
      const result = h.queries.cases;
      const list = AsyncResult.isSuccess(result)
        ? derive(result.value, search, collapsedOf(model, search.group))
        : undefined;
      const page = list?.page;

      const header = h.header
        .class(
          "flex h-12 shrink-0 items-center gap-2 border-b border-border px-1.5",
        )
        .children(
          h.div.class("flex min-w-0 flex-1 items-center gap-3 pl-1.5").children(
            h.h1
              .class("shrink-0 truncate text-foreground " + type.body)
              .attr("id", "cases-title")
              .style(MEDIUM)
              .children("Cases"),
            h.div
              .class("hidden min-w-0 items-center gap-3 md:flex")
              .children(
                EnvironmentSelect(h, search.env, model.popup === "env"),
                SearchField(h, search.q),
              ),
          ),
          h.div.class("flex shrink-0 items-center gap-1 pr-1.5").children(
            h.div.class("flex items-center gap-2").children(
              h.div
                .class("hidden md:block")
                .children(
                  StatusTabs(h, search.view, page?.counts.status ?? {}),
                ),
              h.div
                .class("flex items-center gap-0.5")
                .attrs({ role: "toolbar", "aria-label": "Case options" })
                .children(
                  FilterMenu(h, page ? facetsOf(page, search) : [], model),
                  DisplayMenu(h, search, model),
                ),
            ),
          ),
        );

      const body = (() => {
        if (!list)
          return h.p
            .class("p-6 text-muted-foreground " + type.body)
            .children("Loading cases…");
        if (list.page.total === 0)
          return h.p
            .class("p-6 text-muted-foreground " + type.body)
            .attrs({ "data-bench": "list", "data-rendered-key": list.key })
            .children("No cases match.");
        const activeEntry =
          model.active === null ? undefined : list.entryOfRow[model.active];
        const highlightTop =
          activeEntry === undefined ? 0 : (list.offsets[activeEntry] ?? 0);
        return ScrollArea(h, {
          view: (area) =>
            VirtualList(h, {
              props: {
                count: list.entries.length,
                itemSize: ROW_HEIGHT,
                sizes: list.sizes,
                measure: false,
                overscan: 12,
                initialCount: 40,
                ...(model.scrollTo ? { scrollTo: model.scrollTo } : {}),
              },
              view: (virtual) =>
                area
                  .root(
                    h.div
                      .class("relative flex min-h-0 flex-1 flex-col")
                      .attr("aria-labelledby", "cases-title"),
                  )
                  .children(
                    area
                      .viewport(
                        virtual.viewport(
                          h.div
                            .class(
                              "scroll-fade min-h-0 flex-1 overflow-y-auto overscroll-contain [scrollbar-width:none]",
                            )
                            .attr("data-bench", "viewport"),
                        ),
                      )
                      .children(
                        area.content(h.div).children(
                          h.div
                            .class("relative mx-2 py-2")
                            .on("pointerleave", CasesPageMessage.LeftList())
                            .children(
                              h.div
                                .class(
                                  "fluid-highlight pointer-events-none absolute inset-x-0 top-2 rounded-lg bg-hover",
                                )
                                .attr("data-snap", model.snap ? "" : undefined)
                                .style({
                                  height: ROW_HEIGHT + "px",
                                  transform:
                                    "translateY(" + highlightTop + "px)",
                                  opacity:
                                    activeEntry === undefined ? "0" : "1",
                                }),
                              virtual
                                .list(
                                  h.div.attrs({
                                    "data-bench": "list",
                                    "data-rendered-key": list.key,
                                  }),
                                )
                                .children(
                                  virtual.items.map((index) => {
                                    const entry = list.entries[index]!;
                                    return entry.kind === "header"
                                      ? virtual
                                          .item({
                                            element: h.div
                                              .key("group:" + entry.key)
                                              .class("pb-1"),
                                            index,
                                          })
                                          .children(
                                            h.lazy(
                                              groupHeader,
                                              entry.key,
                                              entry.total,
                                              entry.collapsed,
                                              search.group,
                                            ),
                                          )
                                      : virtual
                                          .item({
                                            element: h.div
                                              .key(entry.item.id)
                                              .class("pb-1"),
                                            index,
                                          })
                                          .children(
                                            h.lazy(
                                              caseRow,
                                              entry.item,
                                              entry.row,
                                              search.group !== "status",
                                            ),
                                          );
                                  }),
                                ),
                              h.span.class("hidden").onMount(MarkRowsPainted()),
                            ),
                        ),
                      ),
                    area.scrollbar({
                      element: h.div.class(
                        "group/scrollbar absolute top-0 right-0 z-20 flex h-full w-2.5 touch-none select-none opacity-0 transition-opacity delay-160 duration-120 ease-out data-hovering:opacity-100 data-hovering:delay-0 data-hovering:duration-160 data-scrolling:opacity-100 data-scrolling:delay-0 data-scrolling:duration-160",
                      ),
                      thumb: h.div.class(
                        "relative mx-auto my-1 h-(--scroll-area-thumb-height) w-1 -translate-x-0.5 rounded-[20px] bg-[rgb(var(--overlay)/0.08)] transition-[background-color,width,height] duration-160 ease-in-out group-hover/scrollbar:w-1.5 group-hover/scrollbar:bg-[rgb(var(--overlay)/0.12)]",
                      ),
                    }),
                  ),
            }),
        });
      })();

      return h.div
        .class("flex h-full min-h-0 w-full flex-1 flex-col overflow-hidden")
        .children(
          MarbleDefs(h),
          header,
          FilterChips(h, search),
          h.div.class("relative flex min-h-0 flex-1 flex-col").children(body),
        );
    },
  })
  .pipe(Component.provide(LiveCases.layer));
