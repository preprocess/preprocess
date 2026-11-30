// Signed-out people get a 404 for a path no route matches, and still go to
// sign-in for anything a real route could serve (the root loader's gate).

import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { describe, expect, it } from "vitest";

import { isUnknownPath } from "../src/server/unknown-path";

const rootRoute = createRootRoute();
const settings = createRoute({
  getParentRoute: () => rootRoute,
  path: "/settings",
});
const routeTree = rootRoute.addChildren([
  createRoute({ getParentRoute: () => rootRoute, path: "/" }),
  createRoute({ getParentRoute: () => rootRoute, path: "/sign-in" }),
  createRoute({ getParentRoute: () => rootRoute, path: "/agents/$agentId" }),
  settings.addChildren([
    createRoute({ getParentRoute: () => settings, path: "/account" }),
  ]),
]);
const router = createRouter({
  routeTree,
  history: createMemoryHistory(),
});
const unknown = (pathname: string) =>
  isUnknownPath(router.matchRoutes(pathname, {}));

describe("isUnknownPath", () => {
  it("is true for a path no route matches", () => {
    expect(unknown("/nonsense-xyz")).toBe(true);
    expect(unknown("/sitemap.xml")).toBe(true);
    expect(unknown("/a/b/c")).toBe(true);
  });

  it("is false for real routes, which stay behind sign-in", () => {
    for (const path of [
      "/",
      "/sign-in",
      "/settings",
      "/settings/account",
      "/agents/invoices",
    ])
      expect(unknown(path)).toBe(false);
  });

  it("is false under a real route's prefix, whose loaders would run", () => {
    expect(unknown("/settings/nonsense")).toBe(false);
    expect(unknown("/agents/invoices/nonsense")).toBe(false);
  });

  it("is false for no matches at all", () => {
    expect(isUnknownPath([])).toBe(false);
  });
});
