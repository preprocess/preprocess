// Which change notices reload a case list (/cases and an agent's Cases tab):
// with the page folds off the agents' too, as before; with them on, only
// grants and groups, since the start list meets synced agents.

import { noticeMatches } from "@preprocess/sync/client";
import type { ChangeKind } from "@preprocess/sync/protocol";
import { describe, expect, it } from "vitest";

import { casesPageNotices } from "../src/features/agent-cases/case-list-notices";

const reloads = (loaderData: unknown, kind: ChangeKind) =>
  casesPageNotices(loaderData).some((s) => noticeMatches(s, kind));

const unfolded = { access: { canAssign: true, startAgents: [] } };
const folded = { rights: { canAssign: true, operates: "all" } };

describe("casesPageNotices", () => {
  it("reloads on agent notices with the page folds off", () => {
    expect(reloads(unfolded, "agents:agt_1")).toBe(true);
    expect(reloads(undefined, "agents:agt_1")).toBe(true);
  });

  it("ignores agent notices with the page folds on", () => {
    expect(reloads(folded, "agents:agt_1")).toBe(false);
    expect(
      reloads({ rights: Promise.resolve(folded.rights) }, "agents:agt_1"),
    ).toBe(false);
  });

  it("reloads on grants and groups either way", () => {
    for (const data of [unfolded, folded]) {
      expect(reloads(data, "directory")).toBe(true);
      expect(reloads(data, "settings:groups")).toBe(true);
    }
  });
});
