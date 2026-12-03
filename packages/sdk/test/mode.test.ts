import { describe, expect, it } from "vitest";

import { agent } from "../src/index.ts";

const base = { instructions: "Read the files.", tools: {} };
const build = (extra: object) => agent({ ...base, ...extra });

describe("mode", () => {
  it("is computer without a sandbox setting", () => {
    expect(agent(base).manifest.mode).toBe("computer");
    expect(build({ mode: "computer" }).manifest.mode).toBe("computer");
  });

  it("is sandbox with a sandbox setting", () => {
    expect(build({ sandbox: { size: "small" } }).manifest.mode).toBe("sandbox");
    const { manifest } = build({ mode: "sandbox", sandbox: { size: "small" } });
    expect(manifest.mode).toBe("sandbox");
    expect(manifest.sandbox?.size).toBe("small");
  });

  it("refuses a mode that contradicts the sandbox setting", () => {
    expect(() =>
      build({ mode: "computer", sandbox: { size: "small" } }),
    ).toThrow(/mode "computer" has no sandbox/);
    expect(() => build({ mode: "sandbox" })).toThrow(
      /mode "sandbox" needs a sandbox setting/,
    );
  });

  it("refuses an unknown mode", () => {
    expect(() => build({ mode: "container" })).toThrow(
      /mode must be one of computer, sandbox/,
    );
  });
});
