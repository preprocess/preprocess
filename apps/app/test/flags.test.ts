import { describe, expect, it } from "vitest";

import { flagOn } from "../src/server/flags";

const env = {
  FLAG_ORGS: JSON.stringify({
    "page-folds": ["org_test"],
    "case-room": ["org_test"],
  }),
};

describe("flagOn", () => {
  it("is on only for the organizations its flag lists", () => {
    expect(flagOn(env, "org_test", "page-folds")).toBe(true);
    expect(flagOn(env, "org_other", "page-folds")).toBe(true);
    expect(flagOn(env, "org_test", "other-flag")).toBe(false);
  });

  it("is off for everyone when FLAG_ORGS is unset or unreadable", () => {
    expect(flagOn({}, "org_test", "other-flag")).toBe(false);
    expect(flagOn({ FLAG_ORGS: "" }, "org_test", "other-flag")).toBe(false);
    expect(flagOn({ FLAG_ORGS: "{" }, "org_test", "other-flag")).toBe(false);
    expect(flagOn({ FLAG_ORGS: "null" }, "org_test", "other-flag")).toBe(false);
    expect(
      flagOn(
        { FLAG_ORGS: '{"other-flag":"org_test"}' },
        "org_test",
        "other-flag",
      ),
    ).toBe(false);
  });

  it("lets the cookie turn a listed organization's flag off", () => {
    expect(flagOn(env, "org_test", "page-folds", "page-folds=off")).toBe(false);
    expect(
      flagOn(env, "org_test", "page-folds", "other=off, page-folds=off"),
    ).toBe(false);
    expect(flagOn(env, "org_test", "page-folds", "page-folds=on")).toBe(true);
    expect(flagOn(env, "org_test", "page-folds", "other=off")).toBe(true);
  });

  it("ignores the cookie for organizations the flag doesn't list", () => {
    expect(flagOn(env, "org_other", "page-folds", "page-folds=on")).toBe(true);
    expect(flagOn(env, "org_other", "page-folds", "page-folds")).toBe(true);
    expect(flagOn(env, "org_other", "page-folds", "page-folds=off")).toBe(true);
  });

  it("is on for every organization, and the cookie opts only a listed one out", () => {
    expect(flagOn({}, "org_other", "page-folds")).toBe(true);
    expect(flagOn({}, "org_other", "page-folds", "page-folds=off")).toBe(true);
    expect(flagOn(env, "org_test", "page-folds")).toBe(true);
    expect(flagOn({}, "org_other", "case-room")).toBe(true);
    expect(flagOn({}, "org_other", "case-room", "case-room=off")).toBe(true);
    expect(flagOn(env, "org_test", "case-room")).toBe(true);
    expect(flagOn(env, "org_test", "case-room", "case-room=off")).toBe(false);
    expect(flagOn(env, "org_other", "case-room", "case-room=off")).toBe(true);
  });
});
