// Research only (research/alchemy-domain-vs-sync, never merged): the sync
// pipe's side of the Alchemy Domain comparison. First paint is the seed a
// page renders with and a new tab's hello -> ready; update latency is a real
// API write (PUT assignees, through its transaction, triggers and poke) until
// the change reaches an open tab. Edit SIZES and PAD below for other runs.

import { orgId, withOrg } from "@preprocess/db/client";
import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import { orgSync } from "../src/sync/org-sync.ts";
import { testEnv } from "./helpers.ts";
import { createFixture, poke, Tab, waitFor } from "./sync-harness.ts";

/** [cases, extra title bytes per case]: the padded run matches the Domain spike's 2.4 MiB list. */
const RUNS: [number, number][] = [
  [2000, 1000],
  [10000, 0],
  [30000, 0],
];
const CHANGES = 50;

const pct = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return +s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]!.toFixed(
    1,
  );
};
const summary = (xs: number[]) => ({
  n: xs.length,
  p50: pct(xs, 50),
  p95: pct(xs, 95),
  max: +Math.max(...xs).toFixed(1),
});
const now = () => performance.now();

describe("sync pipe benchmark", () => {
  for (const [N, PAD] of RUNS)
    it(`${N} cases, ${PAD} pad`, { timeout: 600_000 }, async () => {
      const f = await createFixture(`Bench${N}`);
      const out: Record<string, unknown> = { cases: N, titlePad: PAD };
      // Case ids are global: each run gets its own prefix.
      const tag = `cas_b${N}p${PAD}_`;
      await withOrg(testEnv(), orgId(f.org), (tx) =>
        tx.execute(sql`
        insert into cases (id, organization_id, agent_id, deployment_id, status, source, title, created_at, updated_at)
        select ${tag} || lpad(i::text, 8, '0'), ${f.org},
          case when i % 2 = 0 then ${f.agents.alpha} else ${f.agents.beta} end,
          case when i % 2 = 0 then ${f.deployment.alpha} else ${f.deployment.beta} end,
          'running'::case_status, 'api', 'Invoice ' || i || repeat('x', ${PAD}), now(), now()
        from generate_series(0, ${N - 1}) as i`),
      );
      const stub = orgSync(testEnv(), f.org);
      const rebuilt = now();
      await stub.rebuild(f.org);
      out.backfillMs = Math.round(now() - rebuilt);

      // First paint, server side: the seed a synced page renders with.
      const seedMs: number[] = [];
      let seedBytes = 0;
      for (let i = 0; i < 10; i++) {
        const t = now();
        const seed = await f.owner.call(
          `/v1/orgs/${f.org}/sync/seed?entities=case&need=case`,
        );
        seedMs.push(now() - t);
        expect(seed.status).toBe(200);
        seedBytes = JSON.stringify(seed.body).length;
      }
      out.ownerSeed = {
        ...summary(seedMs),
        MiB: +(seedBytes / 2 ** 20).toFixed(2),
      };

      // First paint, socket: a new tab's hello until ready, rows applied.
      const connectMs: number[] = [];
      for (let i = 0; i < 5; i++) {
        const tab = new Tab(f.owner, f.org);
        const t = now();
        await tab.connect();
        connectMs.push(now() - t);
        expect(tab.rows.size).toBe(N);
        tab.disconnect();
      }
      out.ownerSocketSnapshot = summary(connectMs);
      const memberMs: number[] = [];
      for (let i = 0; i < 5; i++) {
        const tab = new Tab(f.member, f.org);
        const t = now();
        await tab.connect();
        memberMs.push(now() - t);
        out.memberRows = tab.rows.size;
        tab.disconnect();
      }
      out.memberSocketSnapshot = summary(memberMs);

      // Update latency: owner assigns a case through the API; an open tab sees it.
      const owner = new Tab(f.owner, f.org);
      await owner.connect();
      const writeMs: number[] = [];
      const deliveredMs: number[] = [];
      for (let i = 0; i < CHANGES; i++) {
        // Alpha cases (even numbers), which the member may see, alternating assignee.
        const id = `${tag}${String(((i * 7919) % (N / 2)) * 2).padStart(8, "0")}`;
        const who = i % 2 === 0 ? f.memberId : f.ownerId;
        const t = now();
        const put = await f.owner.call(
          `/v1/orgs/${f.org}/cases/${id}/assignees`,
          {
            method: "PUT",
            body: { userIds: [who] },
          },
        );
        writeMs.push(now() - t);
        expect(put.status).toBe(200);
        await waitFor(
          () => owner.rows.get(id)?.assigneeIds[0] === who,
          "assignment",
        );
        deliveredMs.push(now() - t);
      }
      out.apiWriteRoundTrip = summary(writeMs);
      out.writeToTabChange = summary(deliveredMs);

      // The pipe alone: a committed change, the poke the API sends after
      // commit, until an open tab has the row.
      const pipeMs: number[] = [];
      for (let i = 0; i < CHANGES; i++) {
        const id = `${tag}${String((i * 104729 + 1) % N).padStart(8, "0")}`;
        const status = i % 2 === 0 ? "waiting" : "running";
        const t = now();
        await withOrg(testEnv(), orgId(f.org), (tx) =>
          tx.execute(
            sql`update cases set status = ${status}::case_status, updated_at = now() where id = ${id}`,
          ),
        );
        const committed = now();
        await poke(f);
        await waitFor(() => owner.rows.get(id)?.status === status, "status");
        pipeMs.push(now() - committed);
        void t;
      }
      out.commitToTabChange = summary(pipeMs);
      owner.disconnect();

      // What a session check costs: every Api call and socket upgrade pays it.
      const sessionMs: number[] = [];
      for (let i = 0; i < 20; i++) {
        const t = now();
        await f.owner.call("/api/auth/get-session");
        sessionMs.push(now() - t);
      }
      out.getSession = summary(sessionMs);
      console.log(JSON.stringify({ sync: "bench", ...out }));
    });
});
