// Route mounting (PRE-197): each request mounts only the route modules its
// path needs, and only a GET that misses is tried again with everything. So
// every route, on every method, must be mounted by its own path on a cold
// isolate, or a write answers 404 until something else loads its module.

import { Hono } from "hono";
import { describe, expect, it } from "vitest";

import type { Env } from "../src/env.ts";
import { createMounter } from "../src/mount-routes.ts";

const cold = () => {
  const serving = new Hono<{ Bindings: Env }>();
  return {
    serving,
    mounter: createMounter(new Hono<{ Bindings: Env }>(), serving),
  };
};

// A request path for a route: each parameter filled with a placeholder.
const pathFor = (pattern: string) =>
  pattern.replace(/:[A-Za-z0-9_]+(\{[^}]*\})?\??/g, "x");

describe("route mounting", () => {
  it("mounts every route from its own path on a cold isolate", async () => {
    const everything = cold();
    await everything.mounter.mountAll();
    const routes = everything.serving.routes.filter(
      (route) => route.method !== "ALL" && !route.path.includes("*"),
    );
    expect(routes.length).toBeGreaterThan(100);

    const missed: string[] = [];
    for (const route of routes) {
      const { serving, mounter } = cold();
      await mounter.mountFor(pathFor(route.path));
      if (
        !serving.routes.some(
          (mounted) =>
            mounted.method === route.method && mounted.path === route.path,
        )
      )
        missed.push(`${route.method} ${route.path}`);
    }
    expect(missed).toEqual([]);
  });

  it("mounts the case deletion route with the cases", async () => {
    const { serving, mounter } = cold();
    await mounter.mountFor("/v1/orgs/org_x/cases/case_x");
    expect(
      serving.routes.some(
        (route) =>
          route.method === "DELETE" && route.path === "/v1/orgs/:org/cases/:id",
      ),
    ).toBe(true);
  });
});
