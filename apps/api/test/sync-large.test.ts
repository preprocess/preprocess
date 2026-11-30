// Live sync in a large organization (design doc 11, Limits): 30,000 cases.
// Prints the numbers the design doc records; the bounds are loose so a slow
// CI machine passes, and a regression of an order of magnitude doesn't.

import { orgId, withOrg } from "@preprocess/db/client";
import { cases } from "@preprocess/db/schema/cases";
import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import { orgSync } from "../src/sync/org-sync.ts";
import { testEnv } from "./helpers.ts";
import { createFixture, poke, Tab, waitFor } from "./sync-harness.ts";

const CASES = 30_000;

describe("live sync, large organization", () => {
  it(
    `backfills, snapshots and streams with ${CASES} cases`,
    { timeout: 300_000 },
    async () => {
      const f = await createFixture("Bigco");
      const inserted = Date.now();
      await withOrg(testEnv(), orgId(f.org), (tx) =>
        tx.execute(sql`
        insert into cases (id, organization_id, agent_id, deployment_id, status, source, title, created_at, updated_at)
        select 'cas_big' || lpad(i::text, 8, '0'), ${f.org},
          case when i % 2 = 0 then ${f.agents.alpha} else ${f.agents.beta} end,
          case when i % 2 = 0 then ${f.deployment.alpha} else ${f.deployment.beta} end,
          (array['queued','running','waiting','completed','failed'])[1 + i % 5]::case_status,
          'api', 'Invoice ' || i, now() - (i || ' minutes')::interval, now() - (i || ' minutes')::interval
        from generate_series(1, ${CASES}) as i`),
      );
      const insertMs = Date.now() - inserted;

      const stub = orgSync(testEnv(), f.org);
      const rebuilt = Date.now();
      await stub.rebuild(f.org);
      const backfillMs = Date.now() - rebuilt;
      expect((await stub.inspect()).rows).toBe(CASES);

      const owner = new Tab(f.owner, f.org);
      const ownerStarted = Date.now();
      await owner.connect();
      const ownerSnapshotMs = Date.now() - ownerStarted;
      expect(owner.rows.size).toBe(CASES);
      const snapshotBytes = owner.frames.reduce(
        (n, m) => n + JSON.stringify(m).length,
        0,
      );

      const member = new Tab(f.member, f.org);
      const memberStarted = Date.now();
      await member.connect();
      const memberSnapshotMs = Date.now() - memberStarted;
      expect(member.rows.size).toBe(CASES / 2);

      // One change, end to end from commit to both tabs.
      const changed = Date.now();
      await withOrg(testEnv(), orgId(f.org), (tx) =>
        tx
          .update(cases)
          .set({ status: "completed" })
          .where(sql`${cases.id} = 'cas_big00000002'`),
      );
      await poke(f);
      await waitFor(
        () => member.rows.get("cas_big00000002")?.status === "completed",
        "one change",
      );
      const oneChangeMs = Date.now() - changed;

      // A thousand changes in one transaction.
      const bulk = Date.now();
      await withOrg(testEnv(), orgId(f.org), (tx) =>
        tx.execute(
          sql`update cases set status = 'cancelled' where id in (select 'cas_big' || lpad(i::text, 8, '0') from generate_series(1, 1000) as i)`,
        ),
      );
      await poke(f);
      await waitFor(
        () =>
          [...owner.rows.values()].filter((c) => c.status === "cancelled")
            .length === 1000,
        "bulk change",
        30_000,
      );
      const bulkMs = Date.now() - bulk;

      console.log(
        JSON.stringify({
          sync: "large-org",
          cases: CASES,
          insertMs,
          backfillMs,
          ownerSnapshotMs,
          snapshotMiB: +(snapshotBytes / 2 ** 20).toFixed(1),
          snapshotFrames: owner.frames.filter((m) => m.t === "rows").length,
          memberSnapshotMs,
          oneChangeMs,
          bulk1000Ms: bulkMs,
        }),
      );
      expect(backfillMs).toBeLessThan(120_000);
      expect(ownerSnapshotMs).toBeLessThan(60_000);
      expect(oneChangeMs).toBeLessThan(5_000);
      owner.disconnect();
      member.disconnect();
    },
  );
});
