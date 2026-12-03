// Automatic verification of the audit chain (PRE-223): the daily anchor job
// verifies each organization after it signs a day, resuming from the last
// day it verified, and keeps the result for the audit log page and the
// Owners' sidebar notice. POST /audit-events/verify is deprecated and runs
// the same check on request.

import { readAuditEvents } from "@preprocess/db/audit";
import { orgId, withOrg } from "@preprocess/db/client";
import { auditEvents, auditHeads } from "@preprocess/db/schema/audit";
import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";

import {
  anchorAndVerify,
  anchorOrganization,
  dayOf,
  manifestKey,
  recordVerification,
} from "../src/audit-anchor.ts";
import type { Env } from "../src/env.ts";
import { addMember, createOrganization, signUp } from "./helpers.ts";
import type { Client } from "./helpers.ts";

type Verification = {
  ok: boolean;
  checkedThroughSeq: number;
  checkedThroughDay?: string | null;
  anchorsChecked: number;
  firstBreak?: { seq: number; reason: string; day?: string | null };
  verifiedAt: string;
} | null;

const inDays = (days: number) =>
  dayOf(new Date(Date.now() + days * 86_400_000));

const organization = async (name: string) => {
  const owner = await signUp(name);
  const org = await createOrganization(owner.client, name);
  return { owner: owner.client, org, env: owner.client.environment };
};

const read = (client: Client, org: string) =>
  client.call<Verification>(`/v1/orgs/${org}/audit-events/verification`);

// Appends an event whose stored hash doesn't match its content, as if a row
// had been edited after it was written.
const tamper = (env: Env, org: string) =>
  withOrg(env, orgId(org), async (tx) => {
    const [head] = await tx.select().from(auditHeads);
    const [last] = await readAuditEvents(tx, org, { seqs: [head!.seq] });
    const seq = head!.seq + 1;
    await tx.insert(auditEvents).values({
      ...last!,
      seq,
      id: `audit_forged_${seq}_${org}`,
      occurredAt: new Date(),
      ip: null,
      data: { forged: true },
      prevHash: last!.hash,
      hash: last!.hash,
    });
    await tx
      .update(auditHeads)
      .set({ seq, hash: last!.hash })
      .where(eq(auditHeads.organizationId, org));
    return seq;
  });

describe("automatic verification", () => {
  it("is not verified yet before the first signed day", async () => {
    const { owner, org, env } = await organization("Newcomer");
    expect(await recordVerification(env, org)).toBeNull();
    expect((await read(owner, org)).body).toBeNull();
  });

  it("verifies each signed day and resumes from the last one", async () => {
    const { owner, org, env } = await organization("Resumer");
    const today = inDays(0);
    await anchorOrganization(env, org, inDays(1));
    expect(await recordVerification(env, org)).toMatchObject({
      ok: true,
      checkedThroughDay: inDays(1),
      anchorsChecked: 2,
    });

    // Days before the last verified one aren't read again: the next run
    // starts from that day's signed head.
    await env.AUDIT.delete(manifestKey(org, today));
    await anchorOrganization(env, org, inDays(2));
    expect(await recordVerification(env, org)).toMatchObject({
      ok: true,
      checkedThroughDay: inDays(2),
      anchorsChecked: 3,
    });
    const kept = await read(owner, org);
    expect(kept.body).toMatchObject({
      ok: true,
      checkedThroughDay: inDays(2),
    });
    expect(kept.body!.firstBreak).toBeUndefined();
  });

  it("names the tampered event and its day", async () => {
    const { owner, org, env } = await organization("Tampered");
    const today = inDays(0);
    const seq = await tamper(env, org);
    await anchorOrganization(env, org, today);
    const result = await recordVerification(env, org);
    expect(result).toMatchObject({
      ok: false,
      checkedThroughSeq: seq - 1,
      checkedThroughDay: null,
      firstBreak: { seq, reason: "hash_mismatch", day: today },
    });
    expect((await read(owner, org)).body).toMatchObject({
      ok: false,
      firstBreak: { seq, reason: "hash_mismatch", day: today },
    });
  });

  it("keeps the last good day after a break, so later runs check again", async () => {
    const { org, env } = await organization("Rebroken");
    const today = inDays(0);
    await anchorOrganization(env, org, today);
    expect(await recordVerification(env, org)).toMatchObject({ ok: true });
    const seq = await tamper(env, org);
    await anchorOrganization(env, org, inDays(1));
    for (let run = 0; run < 2; run++)
      expect(await recordVerification(env, org)).toMatchObject({
        ok: false,
        checkedThroughDay: today,
        firstBreak: { seq, reason: "hash_mismatch", day: today },
      });
  });

  it("never fails the anchor job when the chain is broken", async () => {
    const { owner, org, env } = await organization("Breaks");
    await tamper(env, org);
    await expect(anchorAndVerify(env, org, inDays(0), false)).resolves.toEqual([
      inDays(0),
    ]);
    expect((await read(owner, org)).body).toMatchObject({ ok: false });
  });

  it("never fails the anchor job when verification itself fails", async () => {
    const { owner, org, env } = await organization("Outage");
    await anchorOrganization(env, org, inDays(0));
    await recordVerification(env, org);
    const before = (await read(owner, org)).body;
    const trusted = manifestKey(org, inDays(0));
    const failing: Env = {
      ...env,
      AUDIT: {
        get: (key: string) =>
          key === trusted
            ? Promise.reject(new Error("storage unavailable"))
            : env.AUDIT.get(key),
        put: (...args: Parameters<R2Bucket["put"]>) => env.AUDIT.put(...args),
      } as R2Bucket,
    };
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await expect(
        anchorAndVerify(failing, org, inDays(1), false),
      ).resolves.toEqual([inDays(1)]);
      expect(logged).toHaveBeenCalledWith(
        expect.stringContaining('"job":"audit-verify"'),
      );
    } finally {
      logged.mockRestore();
    }
    expect((await read(owner, org)).body).toEqual(before);
  });

  it("skips a deleted organization", async () => {
    const { owner, org, env } = await organization("Leaving");
    await anchorAndVerify(env, org, inDays(0), true);
    expect((await read(owner, org)).body).toBeNull();
  });

  it("keeps each organization's result to itself", async () => {
    const broken = await organization("Leaky");
    const sound = await organization("Sealed");
    await tamper(broken.env, broken.org);
    for (const { env, org } of [broken, sound]) {
      await anchorOrganization(env, org, inDays(0));
      await recordVerification(env, org);
    }
    expect((await read(broken.owner, broken.org)).body).toMatchObject({
      ok: false,
    });
    expect((await read(sound.owner, sound.org)).body).toMatchObject({
      ok: true,
    });
    expect((await read(broken.owner, sound.org)).status).toBe(403);
    expect((await read(sound.owner, broken.org)).status).toBe(403);
  });
});

describe("POST /audit-events/verify (deprecated)", () => {
  it("still verifies, returning the state GET /audit-events/verification reads", async () => {
    const { owner, org, env } = await organization("Deprecated");
    const member = await addMember(owner, org, "Viewer");
    const admin = await addMember(owner, org, "Helper", "admin");
    const verify = (client: Client) =>
      client.call<Verification>(`/v1/orgs/${org}/audit-events/verify`, {
        body: {},
      });

    const early = await verify(owner);
    expect(early.status).toBe(200);
    expect(early.body).toBeNull();

    await anchorOrganization(env, org, inDays(0));
    const ran = await verify(admin.client);
    expect(ran.status).toBe(200);
    expect(ran.body).toMatchObject({
      ok: true,
      checkedThroughDay: inDays(0),
      anchorsChecked: 1,
    });
    expect((await read(owner, org)).body).toEqual(ran.body);

    await tamper(env, org);
    const broken = await verify(owner);
    expect(broken.body).toMatchObject({
      ok: false,
      firstBreak: { reason: "hash_mismatch", day: inDays(0) },
    });
    expect((await read(owner, org)).body).toEqual(broken.body);

    expect((await verify(member.client)).status).toBe(403);
    const outsider = await organization("Outsider");
    expect((await verify(outsider.owner)).status).toBe(403);
  });
});
