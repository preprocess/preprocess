import { describe, expect, it } from "vitest";

import { appDomainFor, stageAppDomains } from "../src/stages.ts";

describe("appDomainFor", () => {
  it("leaves production to its deploy environment", () => {
    expect(stageAppDomains.production).toBeUndefined();
    expect(appDomainFor("production", "app.preprocess.com")).toBe(
      "app.preprocess.com",
    );
    expect(appDomainFor("production", "")).toBe("");
  });

  it("serves staging on its host of production's zone", () => {
    expect(appDomainFor("staging", "")).toBe("app-staging.preprocess.com");
  });

  it("keeps previews and self-hosted installs on what they configure", () => {
    expect(appDomainFor("pr-42", "")).toBe("");
    expect(appDomainFor("selfhost", "")).toBe("");
    expect(appDomainFor("selfhost", "preprocess.example.com")).toBe(
      "preprocess.example.com",
    );
  });
});
