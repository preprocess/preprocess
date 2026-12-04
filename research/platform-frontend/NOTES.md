# Spike notes

Both spikes follow CONTRACT.md. What each side did differently, and why.

## Running it

```sh
npm install
npm run build                      # dist/react and dist/effect-ui
npx vite preview --config react/vite.config.ts       # 4173
npx vite preview --config effect-ui/vite.config.ts   # 4174
SIZES=10000,50000,100000 RUNS=5 npx tsx bench/run.ts # results in bench/results
```

Other scripts in `bench/`:

- `profile.ts`: CPU and trace attribution for one interaction, against
  unminified builds
  (`npx vite build --config <x>/vite.config.ts --minify false --outDir $PWD/dist/<react|effect>-prof`,
  previews on 4183 and 4184 with `--bypass-lock`). Output in `bench/profiles/`.
- `probe-live.ts`: a tab switch during the live feed, sampled every 0.5 s, to
  see whether the list ever commits.
- `schema-cost.ts`: Effect Schema on the Cases data in Node: decoding a
  snapshot, and the checks Effect UI's Query runs on an optimistic patch.
- `fluid-closure.cjs`: the Fluid lines the app depends on.
- `compute-node.ts`: the shared list compute alone, in Node.
- `smoke.ts`, `probe-menu.ts`: checks used while building the runner.

## React

- Real Fluid from `@preprocess/ui@fabcf7f`, the app's `CaseInbox` and `CaseRow`
  copied with routing and data loading cut out. TanStack DB is used the way the
  app uses it: the core collection as a keyed store (`react/src/collection.ts`
  is the app's `lib/sync/collection.ts`), read through `useSyncExternalStore`
  (`react/src/synced-rows.ts`).
- Variants, picked from the URL so all share one build:
  - default: the app's code as it is.
  - `?rows=tuned`: `CaseRow` memoized and the parsed search memoized
    (`react/src/main.tsx`), the two bugs this spike found in the app.
  - `?rows=lean`: tuned, and rows without their own ContextMenu and Tooltips
    (`LeanCaseRow`, title attributes instead), the row Effect UI draws.
  - `&defer=0`: the list rendered in the same pass as the controls instead of
    behind `useDeferredValue`.
- `?sortMode=parse` is applied at boot (`sortModeFromUrl`), like the Effect
  side.

## Effect UI

- effect 4.2.0's `effect/ui` with the kit (`effect/ui/kit`), styled by hand with
  Fluid's tokens and Tailwind classes to match the React page.
- Rows come through a `CaseSync` service and one `Query.StreamService` entry
  (`effect-ui/src/live-cases.ts`), the stream-query shape from Effect's guide.
- The filter menu uses facet submenus, as the app does.
- The display menu's checkbox items keep the menu open after a pick, as Fluid's
  multiple-selection dropdown does.
- History restore is off (`effect-ui/src/main.ts`) because TanStack Router has
  no equivalent snapshot. `?restore=1` turns on the Router's default, and the
  benchmark measures it as `effect-restore`.
- Springs: Fluid's `fast` and `moderate` tiers (critically damped, bounce 0) are
  CSS `linear()` curves sampled from x(t) = 1 - (1 + wt)e^(-wt), with wT = 6.64,
  settled to 1% (`effect-ui/src/styles.css`). motion/react runs the same springs
  in JS. The `slow` tier's bounce isn't used on this screen.
- Left open: the filter menu needs Escape twice to close, and two
  `[data-menu-blocker]` elements stay in the DOM after menus close. I didn't
  find out whether the spike or the kit causes it.
