# Platform frontend: keep React + TanStack, or move to Effect UI

Research for Chip, written 2026-12-04 on branch `research/platform-frontend` of
preprocess/preprocess. Never to be merged. Everything here was run on a cloud
machine against synthetic data: no production reads, no sign-ups, no Cloudflare
account.

The question: should the app keep TanStack Start + React + TanStack DB + Fluid
Functionalism, or move to Effect UI (`effect/ui`, effect 4.2.0)? Migration and
sunk cost don't count (Chip, 2026-12-04). Ongoing cost does.

## Verdict

Keep TanStack Start, React, TanStack DB and Fluid, and fix the Cases screen.
Effect UI was faster on every in-page interaction. But once the app's React bugs
are fixed and rows stop mounting their own menu and tooltips, React is 6 to 32
ms behind it (about 15 ms on a tab click), except on grouping, which still
computes the list twice. Fixed React also keeps up during live updates, where
the app as it is can't switch tabs at all at 100k cases. That gap doesn't pay
for what moving would cost every month: a hand-ported fork of Fluid that the
React-only registry can't update, two design systems to keep in step, and an API
in public preview since 2 December with every export marked unstable. Above
about 50k cases both miss the 100 ms budget because of the app's own list code,
so making that code incremental matters more than the choice of framework.

## Options against what matters

"Fixed React" is the `react-sync` variant below: the app's page with its bugs
fixed. Times are p50 at 10k / 50k / 100k cases.

|                                        | Keep React, TanStack and Fluid, fixed                                                                                                                              | Move to Effect UI                                                                                                                                                                                                                                        |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Speed**                              | Tab click 60 / 86 / 131 ms. Meets the 100 ms budget at 10k; at 50k only on tabs, filters and collapse. The app today: 120 / 162 / 197 ms, and scrolling at 15 fps. | Tab click 45 / 72 / 113 ms. 6 to 32 ms faster than fixed React on each interaction; meets the budget at 50k except on grouping. 10 MB less heap at 100k, 115 KB less JavaScript.                                                                         |
| **Multiplayer (live updates)**         | A tab switch during the feed paints in 43 / 63 / 170 ms. The app today never painted within 10 s at 100k (20 of 20 tries), nor in 11 of 20 at 50k.                 | 36 / 52 / 146 ms.                                                                                                                                                                                                                                        |
| **Tenant isolation**                   | The tab holds cases in memory only. TanStack Router keeps a key and an index in history state (`@tanstack/history@1.162.0` `src/index.ts:56-58`).                  | The same in memory. But by default each push writes every mounted query result, here every case in the organisation, into the history entry (`src/ui/Router.ts:1800-1802`, `:1827-1828`). It has to be turned off, or the entry left out (`:1808-1809`). |
| **Audit**                              | No effect. The audit chain is written on the server, in the same transaction as each action (`docs/design/02-audit-chain.md:11`, decision 3).                      | The same.                                                                                                                                                                                                                                                |
| **Self-hosting on Cloudflare and E2B** | Works today: TanStack Start on Workers through `infra/`.                                                                                                           | A client-rendered build is static files that a Worker serves. Server rendering exists (`src/ui/html/HtmlServer.ts`), but I didn't run it on workerd. Neither choice touches E2B.                                                                         |
| **Configurability**                    | Fluid's providers (shape, size, icon and surface contexts) and run mode, as today.                                                                                 | The tokens carry over as CSS (`globals.css`). The providers would be rewritten as Effect services.                                                                                                                                                       |
| **Deletion and retention**             | Case data stays in memory. The app writes only the theme, a panel size and PostHog's keys to browser storage (`grep` of `apps/app/src`).                           | With restore on, cases stay in history entries that survive a reload, and a restored entry shows its saved copy, deleted cases included, until the refetch lands (`Router.ts:1814-1817`). With restore off, the same as React.                           |
| **Agent-drivability**                  | Coding agents know React and TanStack well; the app is 65,474 lines of it. One Playwright script drove both pages through the same DOM hooks.                      | Effect UI postdates every current model, so agents work from the package's 7,287-line guide. Browser automation works the same.                                                                                                                          |
| **Maintenance risk**                   | TanStack DB is a release candidate, behind one 80-line file. Speed depends on review and measurement catching bugs like the four below.                            | Public preview since 2026-12-02, every `@stability` tag `unstable`, and a minor release every four to five weeks. A permanent fork of Fluid, and two design systems.                                                                                     |

## Measurements

**Method.** Both pages follow one contract (`CONTRACT.md`). They render the same
seeded synthetic cases, generated in the browser at boot (`shared/feed.ts`), run
the app's own list code (`caseListPage`, `shared/list.ts`), use the app's row
sizes, and expose the same `data-bench` hooks, so one Playwright script
(`bench/run.ts`) drives both. Both are production Vite builds rendered in the
browser (no server rendering), served by `vite preview` on the same machine: a
cloud VM with 4 AMD EPYC vCPUs and 16 GB, headless Chromium 159.0.8154.6 at
1440×900, no CPU throttling, and a fresh browser context for each run.

Each run does this:

1. Loads the page and waits for rows.
2. Clicks the four status tabs.
3. Types "refund" in the search field, then deletes it (12 keystrokes).
4. Opens the Display menu and changes the grouping three times.
5. Opens the Filter menu and its Agent submenu, and toggles agent options four
   times.
6. Collapses and expands a group four times.
7. Scrolls the list 100 px a frame for 3 s.
8. Starts the live feed (50 changes a second, applied as one frame every 100
   ms), watches it for 4 s, then clicks the four tabs again while it runs.
9. Stops the feed and opens a case.

Each interaction is timed in the page, from the input event's timestamp
(pointerdown, keydown or pointerover) to the first paint that shows the result.
For a list change, that is the render that changes the list's
`data-rendered-key`, then one animation frame and a task. "Minus list compute"
subtracts the time `caseListPage` ran during the interaction, which leaves the
cost of the framework and the components. An interaction that hasn't painted
after 10 s is recorded as 10 s and counted. Samples are pooled over five runs
for each variant and size, and p50 and p95 are nearest-rank
(`bench/summary.ts`). Heap is the used JavaScript heap after a forced garbage
collection. Bundle size is gzip -9 of the built JavaScript and CSS.

The variants (`NOTES.md`):

- `react`: the app's `CaseInbox` and `CaseRow` on real Fluid, as they are.
- `react-tuned`: the row and the parsed search memoized (fixes 1 and 2 below).
- `react-lean`: tuned, with rows that don't mount their own ContextMenu and
  Tooltips (title attributes instead), like the row the Effect UI page draws.
- `react-sync`: lean, with the list rendered in the same pass as the controls
  instead of behind `useDeferredValue` (fix 3).
- `effect`: effect 4.2.0's `effect/ui` with its kit, history restore off.
- `effect-restore`: the same with history restore on, the Router's default.

There were two runs on the same machine and previews, with no failed runs:
`bench/results/throttle1-iso-2026-12-04T06-02-41-889Z.*` (react, react-tuned,
react-lean and effect; 06:02 to 06:37 UTC) and
`bench/results/throttle1-iso-2026-12-04T06-39-18-240Z.*` (react-sync and
effect-restore; 06:39 to 06:48 UTC). The tables come from both, through
`npx tsx bench/report-tables.ts bench/results/throttle1-iso-*.jsonl`.

Runs per size: react 5/5/5, react-tuned 5/5/5, react-lean 5/5/5, react-sync
5/5/5, effect 5/5/5, effect-restore 5/5/5; failed runs: 0

**Input to paint, p50 (p95), ms**

|                          | Cases | react                           | react-tuned                     | react-lean                      | react-sync | effect    |
| ------------------------ | ----- | ------------------------------- | ------------------------------- | ------------------------------- | ---------- | --------- |
| Tab                      | 10k   | 120 (177)                       | 92 (130)                        | 83 (99)                         | 60 (72)    | 45 (55)   |
|                          | 50k   | 162 (201)                       | 137 (174)                       | 115 (153)                       | 86 (116)   | 72 (114)  |
|                          | 100k  | 197 (290)                       | 174 (263)                       | 151 (220)                       | 131 (220)  | 113 (219) |
| Search keystroke         | 10k   | 73 (143)                        | 58 (105)                        | 56 (98)                         | 38 (88)    | 32 (66)   |
|                          | 50k   | 135 (209)                       | 106 (197)                       | 118 (181)                       | 100 (156)  | 89 (152)  |
|                          | 100k  | 212 (345)                       | 205 (326)                       | 189 (325)                       | 192 (298)  | 176 (292) |
| Grouping                 | 10k   | 153 (223)                       | 130 (147)                       | 105 (119)                       | 86 (104)   | 52 (73)   |
|                          | 50k   | 271 (294)                       | 243 (274)                       | 221 (248)                       | 186 (214)  | 105 (126) |
|                          | 100k  | 457 (677)                       | 399 (564)                       | 407 (683)                       | 363 (463)  | 171 (276) |
| Filter toggle            | 10k   | 128 (216)                       | 113 (135)                       | 92 (133)                        | 71 (80)    | 54 (76)   |
|                          | 50k   | 150 (260)                       | 134 (198)                       | 104 (156)                       | 87 (121)   | 55 (130)  |
|                          | 100k  | 213 (317)                       | 149 (270)                       | 151 (280)                       | 109 (205)  | 89 (201)  |
| Collapse a group         | 10k   | 81 (94)                         | 70 (99)                         | 51 (62)                         | 55 (62)    | 43 (57)   |
|                          | 50k   | 126 (148)                       | 119 (140)                       | 98 (107)                        | 99 (164)   | 91 (97)   |
|                          | 100k  | 208 (218)                       | 187 (202)                       | 174 (226)                       | 177 (191)  | 156 (279) |
| Tab during the live feed | 10k   | 144 (184)                       | 99 (133)                        | 72 (97)                         | 43 (59)    | 36 (44)   |
|                          | 50k   | 10 s+ (10 s+) [11/20 over 10 s] | 382 (10 s+) [5/20 over 10 s]    | 181 (10 s+) [5/20 over 10 s]    | 63 (103)   | 52 (86)   |
|                          | 100k  | 10 s+ (10 s+) [20/20 over 10 s] | 10 s+ (10 s+) [20/20 over 10 s] | 10 s+ (10 s+) [20/20 over 10 s] | 170 (501)  | 146 (296) |

**The same, minus list compute, p50 (p95), ms**

|                          | Cases | react      | react-tuned | react-lean | react-sync | effect   |
| ------------------------ | ----- | ---------- | ----------- | ---------- | ---------- | -------- |
| Tab                      | 10k   | 109 (166)  | 83 (123)    | 68 (85)    | 51 (59)    | 35 (42)  |
|                          | 50k   | 122 (151)  | 98 (113)    | 73 (86)    | 53 (60)    | 37 (47)  |
|                          | 100k  | 124 (163)  | 97 (125)    | 73 (88)    | 52 (66)    | 40 (63)  |
| Grouping                 | 10k   | 126 (191)  | 104 (116)   | 80 (89)    | 62 (74)    | 40 (58)  |
|                          | 50k   | 139 (170)  | 119 (139)   | 94 (107)   | 61 (84)    | 38 (47)  |
|                          | 100k  | 146 (227)  | 105 (149)   | 109 (141)  | 72 (88)    | 45 (74)  |
| Filter toggle            | 10k   | 123 (213)  | 107 (125)   | 87 (118)   | 61 (74)    | 50 (69)  |
|                          | 50k   | 130 (209)  | 112 (146)   | 85 (110)   | 64 (93)    | 39 (75)  |
|                          | 100k  | 168 (204)  | 112 (148)   | 104 (178)  | 63 (77)    | 48 (73)  |
| Tab during the live feed | 10k   | 126 (159)  | 88 (106)    | 62 (77)    | 37 (47)    | 28 (35)  |
|                          | 50k   | 667 (3590) | 165 (1944)  | 105 (409)  | 36 (45)    | 28 (35)  |
|                          | 100k  | – (–)      | – (–)       | – (–)      | 71 (139)   | 59 (111) |

**Load, scroll, feed and memory, p50 (p95)**

|                                  | Cases | react       | react-tuned | react-lean  | react-sync  | effect     | effect-restore |
| -------------------------------- | ----- | ----------- | ----------- | ----------- | ----------- | ---------- | -------------- |
| Rows painted from navigation, ms | 10k   | 565 (597)   | 459 (481)   | 422 (530)   | 419 (458)   | 371 (385)  | 364 (372)      |
|                                  | 50k   | 828 (857)   | 742 (834)   | 707 (720)   | 683 (722)   | 612 (639)  | 606 (631)      |
|                                  | 100k  | 1165 (1667) | 1093 (1129) | 1083 (1109) | 1104 (1234) | 959 (1043) | 1009 (1054)    |
| First list compute, ms           | 10k   | 16 (17)     | 16 (18)     | 16 (21)     | 14 (18)     | 13 (17)    | 12 (16)        |
|                                  | 50k   | 65 (74)     | 64 (68)     | 65 (75)     | 64 (67)     | 61 (66)    | 61 (70)        |
|                                  | 100k  | 170 (252)   | 163 (187)   | 155 (164)   | 165 (180)   | 128 (158)  | 141 (150)      |
| Open a case, ms                  | 10k   | 34 (36)     | 33 (35)     | 28 (29)     | 27 (28)     | 37 (39)    | 236 (250)      |
|                                  | 50k   | 45 (56)     | 47 (54)     | 36 (43)     | 43 (47)     | 39 (39)    | 972 (1007)     |
|                                  | 100k  | 58 (71)     | 65 (74)     | 57 (61)     | 73 (85)     | 37 (42)    | 1888 (2185)    |
| Menu open, ms                    | 10k   | 46 (80)     | 50 (78)     | 53 (77)     | 54 (78)     | 27 (41)    | 28 (36)        |
|                                  | 50k   | 45 (82)     | 45 (78)     | 48 (78)     | 49 (78)     | 29 (37)    | 28 (38)        |
|                                  | 100k  | 46 (82)     | 47 (87)     | 47 (80)     | 48 (78)     | 32 (39)    | 32 (37)        |
| Scroll frame interval, ms        | 10k   | 67 (83)     | 17 (33)     | 17 (33)     | 17 (33)     | 17 (33)    | 17 (33)        |
|                                  | 50k   | 67 (83)     | 17 (33)     | 17 (33)     | 17 (33)     | 17 (33)    | 17 (33)        |
|                                  | 100k  | 67 (83)     | 17 (33)     | 17 (33)     | 17 (33)     | 17 (33)    | 17 (33)        |
| Feed frame interval, ms          | 10k   | 17 (50)     | 17 (50)     | 17 (33)     | 17 (33)     | 17 (33)    | 17 (33)        |
|                                  | 50k   | 117 (150)   | 83 (133)    | 17 (100)    | 17 (100)    | 17 (83)    | 17 (83)        |
|                                  | 100k  | 200 (283)   | 183 (250)   | 167 (217)   | 183 (233)   | 17 (200)   | 17 (183)       |
| Feed long-task share, %          | 10k   | 4 (8)       | 1 (2)       | 0 (0)       | 0 (1)       | 1 (1)      | 1 (3)          |
|                                  | 50k   | 77 (79)     | 81 (82)     | 74 (77)     | 73 (75)     | 78 (83)    | 77 (80)        |
|                                  | 100k  | 85 (86)     | 89 (90)     | 90 (90)     | 89 (90)     | 87 (89)    | 88 (88)        |
| List computes per feed frame     | 10k   | 1.9 (2.0)   | 1.0 (1.0)   | 1.0 (1.0)   | 1.0 (1.0)   | 1.0 (1.0)  | 1.0 (1.0)      |
|                                  | 50k   | 1.1 (1.2)   | 1.0 (1.0)   | 1.0 (1.0)   | 1.0 (1.0)   | 1.0 (1.0)  | 1.0 (1.0)      |
|                                  | 100k  | 1.0 (1.0)   | 1.0 (1.0)   | 1.0 (1.0)   | 1.0 (1.0)   | 1.0 (1.0)  | 1.0 (1.0)      |
| Heap after load, MB              | 10k   | 19 (19)     | 16 (16)     | 11 (11)     | 11 (11)     | 10 (10)    | 10 (10)        |
|                                  | 50k   | 39 (39)     | 37 (37)     | 32 (32)     | 32 (32)     | 26 (26)    | 26 (26)        |
|                                  | 100k  | 65 (65)     | 62 (62)     | 57 (57)     | 57 (57)     | 47 (47)    | 47 (47)        |

**What the tables show.**

- Effect UI was the fastest on every in-page interaction, at every size. Fixed
  React (`react-sync`) was 6 to 32 ms behind it, except on grouping. There,
  every React variant computes the list twice per change (2.0 computes in the
  pooled samples, against 1.0 for Effect UI; fix 4 below).
- At 10k cases the app as it is misses the 100 ms budget on tab (120 ms), filter
  (128) and grouping (153), and meets it on search and collapse. Fixed React
  meets it on all of them (tab 60, search 38, filter 71, collapse 55, grouping
  86 ms). At 50k, fixed React meets it on tab (86), filter (87) and collapse
  (99), is at the line on search (100), and misses on grouping (186). Effect UI
  meets it at 50k on everything but grouping (105). At 100k, Effect UI meets it
  only on filter (89), and fixed React on nothing.
- Above 50k cases the app's list code is the limit. One `caseListPage` takes 61
  to 65 ms at 50k and 128 to 170 ms at 100k in both frameworks. During the feed
  it runs once per frame (every 100 ms), so the main thread is busy 73 to 90% of
  the time in every variant at those sizes (feed long-task share).
- During the feed, the app's tab switch didn't paint within 10 s in 11 of 20
  tries at 50k, and in 20 of 20 at 100k. Memoizing and lean rows help only at
  50k (5 of 20). Rendering the list without `useDeferredValue` fixes it: 63 ms
  at 50k and 170 ms at 100k. The deferred render is low priority, and each feed
  frame is an urgent store update that interrupts it, so it starts again and
  doesn't finish while frames keep coming. In one probe run at 50k
  (`bench/probe-live.ts`), the app's list hadn't committed 14.7 s after the
  click, and committed 44 ms after the feed stopped
  (`bench/results/probe-live-react-50000.json`). Effect UI committed in 372 ms
  (`bench/results/probe-live-effect-50000.json`).
- The app scrolls the list at 15 fps (a frame every 67 ms) at every size.
  Memoizing the row (`react-tuned`) brings it to 60 fps, like Effect UI.
- Effect UI used 47 MB of heap at 100k, against 57 MB for fixed React and 65 MB
  for the app as it is. Its JavaScript for this screen is 183 KB gzipped,
  against 299 KB for React (CSS is 25 KB for each). Each bundle holds its own
  router, components and data layer for this one screen.
- First rows painted 371 ms after navigation in Effect UI, 419 ms in fixed React
  and 565 ms in the app at 10k (959, 1,104 and 1,165 ms at 100k). This includes
  generating the data in the browser, which is the same for all.
- Opening a case was faster in React at 10k (27 ms, against 37) and slower at
  100k (73 ms, against 37). Menus opened in 27 to 32 ms in Effect UI and 45 to
  54 ms in React.

**History restore.** Opening a case pushes a history entry. With restore on,
Effect UI first encodes every mounted query result, here every case, and writes
it into the entry that is being left. Opening a case then took 236 ms at 10k,
972 ms at 50k and 1,888 ms at 100k, against 37 to 39 ms with restore off
(`effect-restore` against `effect`). Tab, filter and search changes replace the
entry instead (`Router.patchSearch` defaults to `replace`,
`src/ui/Router.ts:586`), so they don't pay this.

**Where React's remaining time goes.** I profiled the four tab clicks at 10k
once on each side, with unminified builds (`bench/profile.ts`;
`bench/profiles/react-rows-lean-defer-0-tab-10000.json` and
`bench/profiles/effect-tab-10000.json`). These are single runs and slower than
the benchmark. The main thread was busy 503 ms for fixed React and 345 ms for
Effect UI. Both spent about 30 ms in the list code. React's other JavaScript was
react-dom 44 ms, motion 18 ms, Fluid 16 ms (12 of it in `use-fluid-hover`), Base
UI 15 ms and garbage collection 13 ms. Effect UI's was the kit 38 ms (31 of it
in `cssSize`, which reads layout to place the tab indicator,
`src/ui/kit/Tabs.ts:585`) and `View` 12 ms. Time the profile gives to the
browser rather than to a script (style, layout, paint) was 169 ms against 89 ms.
So React's extra time is spread over its reconciler, motion's and Fluid's layout
reads, and more style and layout work. No single fix closes it.

## What gets better for the product

**Fixing the React app.** On the same page, the app as it is against fixed React
(`react-sync`), p50 at 10k / 50k / 100k cases:

|                               | The app today                  | Fixed             |
| ----------------------------- | ------------------------------ | ----------------- |
| Tab click                     | 120 / 162 / 197 ms             | 60 / 86 / 131 ms  |
| Search keystroke              | 73 / 135 / 212 ms              | 38 / 100 / 192 ms |
| Filter toggle                 | 128 / 150 / 213 ms             | 71 / 87 / 109 ms  |
| Tab click during live updates | 144 ms / over 10 s / over 10 s | 43 / 63 / 170 ms  |
| Scrolling                     | 15 fps                         | 60 fps            |
| Heap after load               | 19 / 39 / 65 MB                | 11 / 32 / 57 MB   |

The fixes, in `apps/app/src`:

1. Memoize `CaseRow` (`features/agent-cases/case-inbox.tsx:430`). With fix 2
   this is `react-tuned`: tab 120 to 92 ms at 10k, and scrolling from 15 to 60
   fps.
2. Parse the search once per URL change. `routes/cases/index.tsx:30` and
   `routes/agents/$agentId_/cases/index.tsx:39` call `parseCasesSearch` on every
   render, so every render looks like a new search. Without this fix each feed
   frame computes the list twice at 10k (1.9 computes per frame, against 1.0).
3. Render the list in the same pass as the controls, not behind
   `useDeferredValue` (`case-inbox.tsx:840`). This is what lets a tab switch
   paint during live updates. It also takes about another 20 ms off most
   interactions (`react-lean` to `react-sync`: tab 83 to 60 ms at 10k).
4. Stop `useCollapsedGroups` (`case-inbox.tsx:580-588`, called with
   `search.group` at `:829`) from setting state during render when the grouping
   changes. React computes the list with the old collapsed set, throws that
   render away, and computes it again. Keeping the sets in one state keyed by
   grouping removes the second compute. I didn't measure this as a variant. One
   compute is 61 to 65 ms at 50k and 128 to 170 ms at 100k, which is about what
   each grouping change would save.

Rows that don't each mount a ContextMenu and Tooltips (`react-lean`) took the
tab click from 92 to 83 ms at 10k and from 137 to 115 ms at 50k, and the heap at
100k from 62 to 57 MB. The spike used title attributes for this, which changes
how row tooltips look. In the app it should be one shared Fluid tooltip and one
context menu for the whole list, which I didn't measure.

**Making the list incremental.** At 50k and 100k cases, `caseListPage`
recomputes the whole list on every change and every feed frame, and that takes
most of the budget in both frameworks. This is the biggest gain left, and it's
the same work whichever framework renders the list (see Open questions).

**What moving to Effect UI would add on top.** 6 to 32 ms per interaction (tab
60 to 45 ms at 10k, 131 to 113 ms at 100k), 10 MB less heap at 100k, 115 KB less
JavaScript for this screen, and first rows 48 ms sooner at 10k. Opening a case
is no faster (27 against 37 ms at 10k).

**Worth taking from Effect UI without switching.**

- **A runtime-checked sync protocol.** Effect UI gets one by typing every query
  result with a Schema. The app has none: it casts each message
  (`apps/app/src/lib/sync/socket.ts:176`), and `packages/sync` is TypeScript
  types only. One schema for the protocol in `packages/sync`, used by the sync
  server to encode and by the client to decode, would catch a mismatch between
  the server and an older or newer tab. Write it in zod, not Effect Schema. The
  backend's schemas are already zod (`apps/api`, `packages/sdk`), and in Node
  zod parsed a snapshot 2 to 6 times faster (3, 59 and 87 ms against 22, 123 and
  254 ms for 10k, 50k and 100k cases;
  `bench/results/schema-cost-2026-12-04.jsonl`). Effect Schema would add a
  second schema library without the rest of Effect.
- **One render per change.** Effect UI renders the list in the same pass as the
  input that changed it, with no low-priority render that a feed can interrupt.
  Fix 3 does the same in React.
- **Not worth taking:** history restore of query results, and checks over a
  whole query result on every optimistic patch (Sync pairing, below).

## Fluid parity: what moving would take, and keep costing

Effect UI's kit is behaviour only. Its index calls itself "Unstyled components
for `effect/ui`" (effect@4.2.0 `src/ui/kit/index.ts:2`): 49 components and six
helper modules such as `Positioning`, in 47,964 lines with its `internal/`
folder, and no styles, motion or icons. The designed UI is fixed (Paper designs
plus Fluid), so moving means rebuilding Fluid's look and motion on top of the
kit.

**How much Fluid the app uses.** The app imports 54 Fluid modules (`grep` of
`apps/app/src` for `@preprocess/ui/`). Following their imports inside Fluid
gives 65 files and 22,914 lines of TSX and TS, out of Fluid's 31,983
(`bench/fluid-closure.cjs`, run 2026-12-04 against `@preprocess/ui@fabcf7f`).
Fluid's `globals.css` (1,664 lines) is plain CSS and carries over unchanged.

| Group                                                                                                                                                                                                                                                                                                                                                                                   | Fluid lines | What a port needs                                             |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- | ------------------------------------------------------------- |
| 24 imported components with a kit counterpart: button, loading-button, select, tabs, dropdown and menu-item (Menu), dialog, combobox, command-menu (nearest: Autocomplete in a Dialog), tooltip, context-menu, scroll-area, field, label, input, textarea, password-input, input-copy, checkbox-group, radio-group, switch, avatar, collapsible, sidebar-menu (nearest: NavigationMenu) | 11,403      | Fluid's classes, motion and contexts moved onto kit behaviour |
| 16 imported components with no counterpart: input-message (1,407), card (1,036), banner (703), thinking-steps (634), empty (441), sidebar (374), table (223), chat-message (186), fluid-hover-highlight (168), badge (160), hover-scope (158), thinking-indicator (145), breadcrumb (124), resizable (57), skeleton (20), spinner (16)                                                  | 5,852       | A full port                                                   |
| 14 imported hooks and libs: use-fluid-hover (835), icons (478), the icon, size, shape and surface contexts, springs, use-inline-validation, use-async-action and smaller helpers                                                                                                                                                                                                        | 2,395       | Re-implemented as Effect UI services or plain functions       |
| 11 files those import (sidebar-core 1,670, dropdown-sub, dropdown-search and others)                                                                                                                                                                                                                                                                                                    | 3,264       | As above                                                      |

**Motion is the hard part.** 32 Fluid files import `motion`, Framer Motion's
React build. Effect UI has no animation library. The kit does run enter and exit
through CSS (`data-starting-style`/`data-ending-style`, then waits on
`element.getAnimations()`: `src/ui/kit/internal/transition.ts:20`), so popups
and tabs animate. But Fluid's springs (`lib/springs.ts`) become CSS curves: the
spike sampled the critically damped `fast` (80 ms) and `moderate` (160 ms) tiers
into `linear()` easing by hand (`effect-ui/src/styles.css:5-37`). The `slow`
tier's bounce and Fluid's layout and shared-element animations (the merged
selection backgrounds, the sliding hover highlight) each need their own
hand-written equivalent.

**What the spike shows.** The Effect UI Cases page reproduces Fluid's tabs with
the sliding indicator, the display and filter menus with facet submenus, the
scroll area, the shared row highlight, avatars and the search field. It takes
2,213 lines of TypeScript (`effect-ui/src`; `CasesPage.ts` is 1,271), against
2,037 for the React page on real Fluid (`react/src`, which also holds the
benchmark's variants), both formatted with the repo's Prettier config. The two
render alike at 1440 wide (`screenshots/react-10k.png`,
`screenshots/effect-10k.png`). Two differences were left open: the kit's filter
menu needed Escape twice to close, and two `[data-menu-blocker]` elements stayed
in the DOM after menus closed. I didn't find out whether that's the spike's
wiring or the kit.

**The ongoing cost.** This is what counts under Chip's rule. Fluid is synced
from the Fluid Functionalism registry (`kit/packages/ui/README.md:97-100`;
`registry-inventory.json` last synced 2026-11-25), which publishes React
components only. A port is a permanent fork: every upstream fix would be re-done
by hand in another component model. And preprocess/internal's marketing site (20
files) and status page (10 files) import `@preprocess/ui` as React, so we'd keep
two copies of the design system in step instead of one.

## Sync pairing

What design doc 11 asks of the frontend: one live connection per tab and
organisation, every view, filter, group and count computed in the tab, no second
read path (`docs/design/11-live-sync.md:3-8`), and updates that never reset
scroll, selection, view or filters (invariant 4, `:261-262`).

**React + TanStack DB pairs with it today, though not the way the name
suggests.** The app uses only `@tanstack/db`'s framework-free core (pinned to
`1.0.0-rc.1.6`, `apps/app/package.json`) as a keyed row store. Only the sync
socket writes it (`apps/app/src/lib/sync/collection.ts:1-6`), and React reads it
through `useSyncExternalStore`. There is no `@tanstack/react-db` and no live
query anywhere in `apps/` or `packages/` (`grep`, 2026-12-04). Views are
computed by plain functions (`caseListPage`). So it doesn't matter that TanStack
DB publishes adapters for React, Vue, Solid, Svelte and Angular but none for
Effect or Lit (npm, `@tanstack/*-db` at `1.0.0-rc.1.7`, checked 2026-12-04): the
store would plug into Effect UI as easily as into React.

**Effect UI pairs through a stream query.** In the spike a `CaseSync` service
streams the snapshot and then the frames, and one `Query.StreamService` entry
folds them into a `ReadonlyMap` of every case (`effect-ui/src/live-cases.ts`).
That's the shape of Effect's own guide
(`ai-docs/src/90_ui/04_data/20_stream-queries.ts`). It met the contract: one
connection, everything computed in the tab, one list compute per feed frame.
Neither spike tested scroll and selection under frames.

Two costs come with it, because a query result in Effect UI is a Schema-typed
value the framework encodes:

- History restore, on by default (`src/ui/html/BrowserRouter.ts:152-153`),
  encodes every mounted Model and query result before each navigation and writes
  it into the history entry's `state`, "so it survives a reload"
  (`src/ui/Router.ts:1800-1802`, `:1827-1828`). With an org-wide entry, that's
  every case in the organisation, on every push. Measured: opening a case took
  236 ms at 10k cases, 972 ms at 50k and 1,888 ms at 100k with restore on,
  against 37 to 39 ms with it off (Measurements).
- An optimistic write runs `isSuccess` over the whole patched value, encodes the
  result before and after, and compares the two encodings with `Equal.equals`
  (`src/ui/Query.ts:6557-6570`, `:6672-6698`, `:6726-6740`). These checks are in
  the production bundle. In Node, on the spike's Cases schema, one patch's
  checks take 253 ms at 10k cases, 1,242 ms at 50k and 2,536 ms at 100k
  (`bench/schema-cost.ts`, median of 7,
  `bench/results/schema-cost-2026-12-04.jsonl`). The spike has no optimistic
  writes, so I didn't measure this in the browser.

The fix on the Effect side would be per-agent or per-view entries instead of one
org-wide entry. That gives up part of "compute every view in the tab".

**The protocol isn't checked at runtime today, on either side.** The app casts
`JSON.parse(event.data) as ServerMessage`
(`apps/app/src/lib/sync/socket.ts:176`), and `packages/sync/src/protocol.ts` is
TypeScript types only. Adding a check costs about as much as `JSON.parse` again
for a snapshot, and little for a frame. In Node, parsing a snapshot of 10k, 50k
and 100k cases takes 24, 101 and 205 ms with `JSON.parse`. Decoding it then
takes 22, 123 and 254 ms with Effect Schema, and 3, 59 and 87 ms with zod 4.6.7,
the backend's version (`bench/schema-cost.ts`, median of 7,
`bench/results/schema-cost-2026-12-04.jsonl`). A frame at 50 changes a second
holds about five rows.

**Alchemy Domain doesn't change this.** Its frontend adapters target Foldkit and
Effect UI, the latter "experimental" (`@alchemy.run/domain@2.0.0-beta.88`,
`skills/alchemy-domain/references/frontend.md:190-192`), and none target React.
That would favour Effect UI only if the backend moved to Domain, which
PLAT-230's research turned down (`origin/research/alchemy-domain-vs-sync`,
`research/alchemy-domain-vs-sync.md`, Verdict).

## Risks

- **Effect UI is two days old.** `effect/ui` first shipped in effect 4.2.0 on
  2026-12-02; effect 4.1.0 has no `./ui` export (npm registry, read 2026-12-04).
  All 1,976 `@since` tags in `src/ui` say 4.2.0, and all 1,874 `@stability` tags
  say `unstable`. Its site says "Effect UI is in public preview"
  (https://ui.effect.website/, read 2026-12-04). Effect has shipped a minor
  every four to five weeks since 4.0 (4.0.0 on 2026-10-01, 4.1.0 on 10-29, 4.2.0
  on 12-02). A preview API that changes each minor is a cost we'd pay every
  month, on every screen.
- **Two design systems.** See Fluid parity: a permanent fork of Fluid, kept in
  step with the React Fluid that marketing and status keep using.
- **Coding agents start cold on Effect UI.** It postdates every current model's
  training data. The package ships its own guide (`ai-docs/src/90_ui`, 106
  files, 7,287 lines), and the spike was built from it, but every change leans
  on that guide instead of on what the model already knows. The app is 65,474
  lines of TypeScript and React today (`.ts` and `.tsx` in `apps/app/src`).
- **Effect UI defaults that need overriding.** History restore writes tenant
  data into the browser's session history, and optimistic-patch checks run over
  whole entries in production. Both are fixable, but each is a default the team
  would have to know to turn off.
- **React's speed depends on discipline the framework doesn't enforce.** The
  four bugs this spike found in the app (unmemoized rows, the search reparsed
  every render, a deferred list the feed can starve, a grouping change that
  computes the list twice) are ordinary React mistakes, and all four sit on the
  app's most-used screen. Effect UI's version was fast without any of that care.
  Keeping React means checking for these in review and measuring each change, as
  Chip's speed rule already asks.
- **TanStack DB is a release candidate** (`1.0.0-rc.1.6` in the app). The risk
  is contained: one 80-line file wraps it, and its header says replacing it
  means rewriting that file only (`apps/app/src/lib/sync/collection.ts:1-6`).
- **What the numbers can't show.** Synthetic rows, a local server, headless
  Chromium on a 4-vCPU cloud VM without CPU throttling, client-rendered builds
  of both (no SSR), and the Cases screen without the app shell. Real devices are
  slower; the ratios matter more than the absolute numbers.

## Open questions

- How many cases does a large organisation hold, and how fast do they change?
  The budget is met or missed depending on that number.
- Do the React fixes hold in the real app, with the app shell, on production?
  Chip's rule asks for a production before-and-after on any change to loading or
  interaction.
- Can `caseListPage` (`shared/list.ts`, the app's own code) work incrementally
  instead of recomputing the list on every change? At 50k and above it takes
  most of the budget on its own, in both frameworks.
- Server rendering: Effect UI has it (`src/ui/html/HtmlServer.ts`,
  `HtmlHydrate.ts`), but I didn't run it on workerd. Both spikes were measured
  as client-rendered builds.
- The kit's menu quirks (two Escapes, leftover blockers): spike or kit?

## Sources

**This branch** (`research/platform-frontend`, under
`research/platform-frontend/`):

- `CONTRACT.md` and `NOTES.md`: what both spikes build, and how they differ.
- `bench/run.ts`, `bench/summary.ts` and `bench/report-tables.ts`: the benchmark
  and its tables.
- `bench/results/throttle1-iso-2026-12-04T06-02-41-889Z.{md,json,jsonl}` and
  `bench/results/throttle1-iso-2026-12-04T06-39-18-240Z.{md,json,jsonl}`: the
  two benchmark runs.
- `bench/results/schema-cost-2026-12-04.jsonl` (`bench/schema-cost.ts`, Node
  24.22.3): schema costs.
- `bench/results/probe-live-react-50000.json` and
  `bench/results/probe-live-effect-50000.json` (`bench/probe-live.ts`): single
  live-feed probes.
- `bench/profiles/react-rows-lean-defer-0-tab-10000.json` and
  `bench/profiles/effect-tab-10000.json` (`bench/profile.ts`): single profiled
  runs.
- `bench/fluid-closure.cjs`: the Fluid lines the app depends on.
- `screenshots/react-10k.png`, `effect-10k.png`, `react-100k.png` and
  `effect-100k.png`.

**Packages**, read in `research/platform-frontend/node_modules` on 2026-12-04:

- effect@4.2.0: `src/ui/Router.ts:586` and `:1797-1830`;
  `src/ui/html/BrowserRouter.ts:152-153`; `src/ui/Query.ts:6557-6570`,
  `:6672-6698` and `:6726-6740`; `src/ui/kit/index.ts:2`;
  `src/ui/kit/Tabs.ts:585`; `src/ui/kit/internal/transition.ts:20`;
  `src/ui/html/HtmlServer.ts` and `HtmlHydrate.ts`; `ai-docs/src/90_ui`.
- @tanstack/history@1.162.0: `src/index.ts:56-58` and `:259-260`.
- @preprocess/ui@fabcf7f (Fluid): `lib/springs.ts`, `hooks/use-fluid-hover.ts`.
- zod@4.6.7, the version `apps/api` resolves.
- @alchemy.run/domain@2.0.0-beta.88:
  `skills/alchemy-domain/references/frontend.md:190-192`.

**Repositories**, read on 2026-12-04:

- preprocess/preprocess at 58ed096:
  `apps/app/src/features/agent-cases/case-inbox.tsx:430`, `:580-588`, `:829` and
  `:840`; `apps/app/src/routes/cases/index.tsx:30`;
  `apps/app/src/routes/agents/$agentId_/cases/index.tsx:39`;
  `apps/app/src/lib/sync/collection.ts:1-6`;
  `apps/app/src/lib/sync/socket.ts:176`; `apps/app/package.json:32`;
  `packages/sync/src/protocol.ts`; `docs/design/11-live-sync.md:3-8` and
  `:261-262`; `docs/design/02-audit-chain.md:3-13`.
- preprocess/kit: `packages/ui/README.md:97-100`;
  `packages/ui/registry-inventory.json:3` (`"syncedAt": "2026-11-25"`).
- preprocess/internal: `apps/marketing` (20 files) and `apps/status` (10 files)
  import `@preprocess/ui`.
- `origin/research/alchemy-domain-vs-sync`:
  `research/alchemy-domain-vs-sync.md`.

**Web**, read on 2026-12-04:

- https://ui.effect.website/: "Effect UI is in public preview".
- The npm registry: `effect` publish times (4.0.0 on 2026-10-01, 4.1.0 on
  2026-10-29, 4.2.0 on 2026-12-02), the `./ui` exports of 4.1.0 (none) and 4.2.0
  (10), and the `@tanstack/*-db` adapters at 1.0.0-rc.1.7.
