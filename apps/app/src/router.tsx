import { createRouter } from "@tanstack/react-router";

import { RouteError } from "./components/route-states";
import { routeTree } from "./routeTree.gen";
// Keep the build:probe entry reachable; real builds define its guard as false.
import "./bundle-probe";

export function getRouter() {
  return createRouter({
    routeTree,
    defaultErrorComponent: RouteError,
    scrollRestoration: true,
    // Revisiting a page within 15 s reuses its loader data; a write the
    // browser makes refreshes what it changed (lib/data-changed.ts).
    defaultStaleTime: 15_000,
    // Resting on or focusing a link for 50 ms loads its page, so even a quick
    // click finds it on the way; that data serves the click for 30 s.
    defaultPreload: "intent",
    defaultPreloadDelay: 50,
    defaultPreloadStaleTime: 30_000,
  });
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof getRouter>;
  }
}
