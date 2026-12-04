import * as AI from "@alchemy.run/ai";
import * as E2B from "@alchemy.run/e2b";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

/**
 * What the spike would provide with an E2B key: a custom AI.Sandboxes on
 * E2B. It differs from AIE2B.Sandboxes in one line: `autoPause: true`, so an
 * idle sandbox is paused (files and memory kept) instead of killed at its
 * timeout, which AIE2B.Sandboxes' create call leaves to E2B's default (kill).
 * Not run: no E2B key.
 */
export const E2BSandboxes = Layer.effect(
  AI.Sandboxes,
  Effect.gen(function* () {
    const base = yield* E2B.Template("CaseBase", { image: "node:22-bookworm" });
    const sandboxes = yield* E2B.CreateSandbox(base);
    const find = (key: string) => sandboxes.list({ metadata: { key }, state: ["running", "paused"] });
    return {
      open: Effect.fn(function* (key: string) {
        const [existing] = yield* find(key);
        return existing
          ? yield* sandboxes.connect(existing.sandboxID, { timeout: 600 })
          : yield* sandboxes.create({ metadata: { key }, timeout: 600, autoPause: true });
      }),
      suspend: Effect.fn(function* (key: string) {
        const [existing] = yield* find(key);
        if (existing?.state !== "running") return;
        const sandbox = yield* sandboxes.connect(existing.sandboxID);
        yield* sandbox.pause();
      }),
      remove: Effect.fn(function* (key: string) {
        const found = yield* find(key);
        yield* Effect.forEach(found, (sandbox) => sandboxes.kill(sandbox.sandboxID));
      }),
    };
  }),
).pipe(Layer.provide(E2B.CreateSandboxHttp));
