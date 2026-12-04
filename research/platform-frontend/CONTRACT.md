# Spike contract

Both spikes render the Cases list from the same synthetic data and expose the
same DOM hooks, so one Playwright suite (bench/) drives both.

## Data

- Rows: `generateCases(n, seed)` from `shared/feed.ts`, with `n` and `seed` read
  from the page URL by `datasetFromUrl()` (`?n=100000`, default 10000). Generate
  them once at boot, in the browser.
- Live updates: call `installLiveFeed(initialRows, applyFrame)` once at boot. It
  puts `window.__feed` on the page; the benchmark calls `__feed.start(rate)` and
  `__feed.stop()`. `applyFrame` receives `{ upserts, deletes }` every 100 ms
  while running and must apply them to the app's row store (upsert by id, delete
  by id).
- List logic: call `caseListPage(rows, search, collapsed, LIST_OPTIONS)` and
  `listEntries(...)` from `shared/list.ts`, the app's own code. Wrap the
  `caseListPage` call in `timed("list-compute", () => ...)` from
  `shared/bench-hooks.ts` so the benchmark can subtract compute from rendering.
  Do not add your own caching of the list result beyond what the framework does
  idiomatically (memoizing on unchanged inputs is fine).
- Row heights and spacing: `ROW_HEIGHT` 40, `HEADER_HEIGHT` 36, `ITEM_GAP` 4,
  `LIST_PADDING` 8 (shared/list.ts), as in the app.

## Screen

The /cases page as apps/app/src/features/agent-cases/case-inbox.tsx draws it at
1440 wide, without the app sidebar: page header (title "Cases", environment
select, search field, status tabs with counts, Filter and Display toolbar
buttons), filter chips row, then the virtualized list grouped by status by
default with collapsible group headers. A row shows status glyph (when not
grouped by status), display id, title, preview badge, agent, Awaiting badge,
Needs assignment badge, assignee avatars (max 3, then +N), cost, updated date.
Hovering rows moves one shared highlight (FluidHoverHighlight). j/k and arrows
move it; Enter opens the case. Clicking a row opens `/case/<id>`, a minimal case
page (title and id is enough) with a link back.

Filter menu: the app uses facet submenus (Agent, Awaiting, Needs assignment)
with checkbox items and counts (components/list-controls.tsx). Build the same
shape if the kit allows it; if submenus are not feasible, one menu with the
three facets as labelled sections is acceptable. Record which in your notes.

Display menu: Grouping (Status, Agent, No grouping) and Ordering (Last updated,
Oldest update, Newest, Oldest), checked items.

## DOM hooks (data-bench attributes)

| Element                                    | Attributes                                                                                                            |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------- |
| Each status tab                            | `data-bench="tab"` `data-view="all                                                                                    | waiting  | active                              | done"` |
| Filter toolbar button                      | `data-bench="filter-trigger"`                                                                                         |
| Each filter option (checkbox item)         | `data-bench="filter-option"` `data-facet="agent                                                                       | awaiting | assignment"` `data-value="<value>"` |
| Filter submenu trigger (if submenus)       | `data-bench="filter-facet"` `data-facet="..."`                                                                        |
| Display toolbar button                     | `data-bench="display-trigger"`                                                                                        |
| Grouping items                             | `data-bench="grouping"` `data-value="status                                                                           | agent    | none"`                              |
| Search input                               | `data-bench="search"`                                                                                                 |
| Scroll viewport (the element that scrolls) | `data-bench="viewport"`                                                                                               |
| The rows' container                        | `data-bench="list"` `data-rendered-key="<renderKey(search, collapsed)>"` set in the same render that draws those rows |
| Each case row (the clickable element)      | `data-bench="row"` `data-id="<case id>"`                                                                              |
| Each group header                          | `data-bench="group-header"` `data-key="<group key>"`                                                                  |
| Case page root                             | `data-bench="case-page"` `data-id="<case id>"`                                                                        |

`renderKey` is in shared/search.ts. Call `markRowsPainted()` from
shared/bench-hooks.ts once, when the first rows are committed to the DOM.

## Servers

- React: `npm run dev:react` (port 5173), `npm run build:react` to `dist/react`.
- Effect UI: `npm run dev:effect` (port 5174), `npm run build:effect` to
  `dist/effect-ui`.
- Both use `apps/app/public` as the public dir, so `/fonts/InterVariable.woff2`
  resolves, and Tailwind 4 with `@preprocess/ui/styles.css` for the Fluid
  tokens.
