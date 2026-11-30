// Seeded simulation of live sync (design doc 11), after cf-sync's harness:
// random writes, grants and revocations, lost pokes, lost frames,
// disconnects and projection rebuilds. Whatever happens, every tab ends up
// holding exactly the cases its person may see in Postgres, and a Member's
// tab never holds a case of an agent it has lost, once the revocation is
// delivered.

import { describe, expect, it } from "vitest";

import { orgSync } from "../src/sync/org-sync.ts";
import { testEnv } from "./helpers.ts";
import {
  alarm,
  createFixture,
  db,
  poke,
  sleep,
  Tab,
  truth,
  waitFor,
  type Fixture,
} from "./sync-harness.ts";

const mulberry32 = (seed: number) => () => {
  seed |= 0;
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const STATUSES = [
  "queued",
  "running",
  "waiting",
  "completed",
  "failed",
] as const;
const SEEDS = [1, 7, 42, 1337, 90210];
const STEPS = 40;

const settle = async (f: Fixture, tabs: { tab: Tab; userId: string }[]) => {
  for (const { tab } of tabs) if (tab.closed || !tab.ws) await tab.connect();
  // Two alarms: the first pulls and beats; a tab that missed a frame asks
  // again and is caught up before the second.
  await alarm(f);
  await sleep(20);
  await alarm(f);
  for (const { tab, userId } of tabs) {
    const want = await truth(f, userId);
    await waitFor(
      () =>
        JSON.stringify([...tab.statuses()].sort()) ===
        JSON.stringify([...want].sort()),
      `tab of ${userId} to converge`,
    );
  }
};

describe("live sync simulation", () => {
  for (const seed of SEEDS)
    it(`converges under faults (seed ${seed})`, async () => {
      const random = mulberry32(seed);
      const pick = <T>(items: readonly T[]) =>
        items[Math.floor(random() * items.length)]!;
      const f = await createFixture(`Sim ${seed}`);
      const owner = new Tab(f.owner, f.org);
      const member = new Tab(f.member, f.org);
      const tabs = [
        { tab: owner, userId: f.ownerId },
        { tab: member, userId: f.memberId },
      ];
      for (const { tab } of tabs) {
        // Frames that move the cursor may be lost; the gap check recovers.
        tab.drop = (m) =>
          m.t === "changes" && m.from !== m.to && random() < 0.1;
        await tab.connect();
      }
      let betaGranted = false;
      const live: string[] = [];
      const counts = {
        writes: 0,
        lostPokes: 0,
        reconnects: 0,
        rebuilds: 0,
        revokes: 0,
      };
      for (let step = 0; step < STEPS; step++) {
        const roll = random();
        if (roll < 0.35) {
          live.push(
            ...(await db(f).addCases(
              pick(["alpha", "beta"] as const),
              1 + Math.floor(random() * 3),
            )),
          );
          counts.writes++;
        } else if (roll < 0.6 && live.length) {
          await db(f).setStatus([pick(live)], pick(STATUSES));
          counts.writes++;
        } else if (roll < 0.7 && live.length) {
          const id = live.splice(Math.floor(random() * live.length), 1)[0]!;
          await db(f).remove([id]);
          counts.writes++;
        } else if (roll < 0.82) {
          if (betaGranted) {
            await db(f).revoke("beta");
            counts.revokes++;
          } else await db(f).grant("beta");
          betaGranted = !betaGranted;
          await poke(f);
          // Revocation is never left to chance: once its poke is processed,
          // the Member's tab drops every beta case.
          if (!betaGranted && member.ws)
            await waitFor(
              () =>
                ![...member.rows.values()].some((c) => c.agentSlug === "beta"),
              "revocation",
            );
          continue;
        } else if (roll < 0.9) {
          const { tab } = pick(tabs);
          tab.disconnect();
          await tab.connect();
          counts.reconnects++;
        } else if (roll < 0.93) {
          await orgSync(testEnv(), f.org).rebuild(f.org);
          for (const { tab } of tabs) {
            await waitFor(() => tab.closed !== null, "rebuild close");
            await tab.connect();
          }
          counts.rebuilds++;
        }
        if (random() < 0.7) await poke(f);
        else counts.lostPokes++;
        if (!betaGranted && member.ws)
          expect(
            [...member.rows.values()].some((c) => c.agentSlug === "beta"),
          ).toBe(false);
      }
      await settle(f, tabs);
      console.log(
        JSON.stringify({
          sync: "simulation",
          seed,
          ...counts,
          gaps: owner.sync.state.gaps + member.sync.state.gaps,
        }),
      );
      for (const { tab } of tabs) tab.disconnect();
    });
});
