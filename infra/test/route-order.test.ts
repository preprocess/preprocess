// Workers routes for the API's paths on the app's domain are created last,
// as their own resources (alchemy.run.ts, apiRoutesOnApp), so a route that
// can't be created leaves both Workers deployed. This pins the Alchemy
// scheduling that relies on: a failed node fails only itself and what waits
// on it, and never interrupts its siblings. Actions stand in for the Workers
// and routes; resources wait on their upstreams the same way.

import { readFileSync } from "node:fs";

import { Action, inMemoryState } from "alchemy";
import * as Alchemy from "alchemy";
import { deploy } from "alchemy/Deploy";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import { describe, expect, it } from "vitest";

const run = async (failing: string) => {
  const done: string[] = [];
  const step = (name: string) =>
    Action(`Test.${name}`, (input: { after: unknown[] }) =>
      Effect.suspend(() => {
        void input;
        if (name === failing)
          return Effect.fail(new Error(`${name} could not be created`));
        done.push(name);
        return Effect.succeed(name);
      }),
    );
  const Api = step("Api");
  const App = step("App");
  const Consumer = step("Consumer");
  const Route = step("Route");
  const stack = Alchemy.Stack(
    "route-order",
    { providers: Layer.empty, state: inMemoryState() },
    Effect.gen(function* () {
      const api = yield* Api("Api", { after: [] });
      const app = yield* App("App", { after: [api] });
      yield* Consumer("Consumer", { after: [api] });
      yield* Route("Route", { after: [api, app] });
    }),
  );
  const exit = await Effect.runPromiseExit(
    deploy({ stack, stage: "test" }) as unknown as Effect.Effect<
      unknown,
      unknown,
      never
    >,
  );
  return { done: done.sort(), failed: Exit.isFailure(exit) };
};

describe("Alchemy's apply order for the API's routes", () => {
  it("deploys both Workers and their other dependents when a route fails", async () => {
    expect(await run("Route")).toEqual({
      done: ["Api", "App", "Consumer"],
      failed: true,
    });
  });

  it("would hold back the app if the routes were part of the API Worker", async () => {
    expect(await run("Api")).toEqual({ done: [], failed: true });
  });

  it("declares the routes as their own resources after both Workers", () => {
    const stack = readFileSync(
      new URL("../alchemy.run.ts", import.meta.url),
      "utf8",
    );
    const api = stack.slice(stack.indexOf('Cloudflare.Worker("Api"'));
    const apiProps = api.slice(0, api.indexOf("\n    });"));
    expect(apiProps).not.toMatch(/\broutes:/);
    const route = stack.slice(stack.indexOf("Cloudflare.Workers.WorkerRoute("));
    expect(stack.indexOf("Cloudflare.Workers.WorkerRoute(")).toBeGreaterThan(
      stack.indexOf('Cloudflare.Worker("Api"'),
    );
    expect(route).toMatch(/app\.domain/);
    expect(route).toMatch(/script: api\.workerName/);
  });
});
