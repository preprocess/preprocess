import "./styles.css";

import { FluidProvider } from "@preprocess/ui/lib/fluid-provider";
import { fontWeights } from "@preprocess/ui/lib/font-weight";
import {
  Link,
  Outlet,
  RouterProvider,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { useMemo } from "react";
import { createRoot } from "react-dom/client";

import type { Case } from "../../shared/case";
import { caseTitle } from "../../shared/case";
import { sortModeFromUrl } from "../../shared/bench-hooks";
import {
  datasetFromUrl,
  generateCases,
  installLiveFeed,
} from "../../shared/feed";
import {
  casesSearchForUrl,
  parseCasesSearch,
  type CasesInboxSearch,
  type CasesSearchParams,
} from "../../shared/search";
import { CaseInbox } from "./case-inbox";
import { createSyncedCollection } from "./collection";
import { useSyncedRows } from "./synced-rows";

performance.mark("boot");
sortModeFromUrl();
const { n, seed } = datasetFromUrl();
const initial = generateCases(n, seed);
const cases = createSyncedCollection<Case>("cases");
cases.apply(initial, [], true);
cases.markReady();
performance.mark("data-ready");
installLiveFeed(initial, (frame) =>
  cases.apply(frame.upserts, frame.deletes, false),
);

const rootRoute = createRootRoute({
  component: () => (
    <FluidProvider shape="pill">
      <Outlet />
    </FluidProvider>
  ),
});

const listRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  validateSearch: (search: Record<string, unknown>): CasesSearchParams =>
    casesSearchForUrl(parseCasesSearch(search)),
  component: CasesPage,
});

// The app parses the search on every render (routes/cases/index.tsx:30), so
// useDeferredValue in CaseInbox sees a new object and renders the list twice
// per sync frame. The tuned variants parse it once per URL change.
const rowsMode = new URLSearchParams(location.search).get("rows");
const TUNED = rowsMode === "tuned" || rowsMode === "lean";

function CasesPage() {
  const rows = useSyncedRows(cases);
  const raw = listRoute.useSearch();
  const parsed = useMemo(() => parseCasesSearch(raw), [raw]);
  const search = TUNED ? parsed : parseCasesSearch(raw);
  const navigate = listRoute.useNavigate();
  return (
    <CaseInbox
      cases={rows}
      onSearchChange={(patch: Partial<CasesInboxSearch>) => {
        void navigate({
          search: (previous) => ({
            ...casesSearchForUrl({ ...parseCasesSearch(previous), ...patch }),
            ...keepDataset(previous),
          }),
          replace: true,
        });
      }}
      search={search}
    />
  );
}

/** Keep the benchmark parameters (n, seed, sortMode, rows) in the URL. */
function keepDataset(previous: Record<string, unknown>) {
  const out: Record<string, unknown> = {};
  if (previous.n !== undefined) out.n = previous.n;
  if (previous.seed !== undefined) out.seed = previous.seed;
  if (previous.sortMode !== undefined) out.sortMode = previous.sortMode;
  if (previous.rows !== undefined) out.rows = previous.rows;
  return out;
}

const caseRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/case/$caseId",
  component: CasePage,
});

function CasePage() {
  const { caseId } = caseRoute.useParams();
  const rows = useSyncedRows(cases);
  const item = rows.find((row) => row.id === caseId);
  return (
    <div
      className="flex flex-col gap-3 p-6"
      data-bench="case-page"
      data-id={caseId}
    >
      <Link className="text-caption text-muted-foreground" to="/">
        ← Cases
      </Link>
      <h1
        className="text-body text-foreground"
        style={{ fontVariationSettings: fontWeights.semibold }}
      >
        {item ? caseTitle(item) : caseId}
      </h1>
      <p className="text-caption text-muted-foreground">{caseId}</p>
    </div>
  );
}

const router = createRouter({
  routeTree: rootRoute.addChildren([listRoute, caseRoute]),
  defaultPreload: false,
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

createRoot(document.getElementById("root")!).render(
  <RouterProvider router={router} />,
);
