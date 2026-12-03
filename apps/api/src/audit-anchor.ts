// The daily signed copy of each organization's audit chain (doc 02). For
// organization o and UTC day d it writes, to the AUDIT bucket:
//
//   audit/{o}/{yyyy}/{mm}/{dd}/events.ndjson  canonical events of d, by seq
//   audit/{o}/{yyyy}/{mm}/{dd}/manifest.json  head of the chain at the end of d, signed
//
// A day with no events still gets a manifest, so a truncated tail shows.
// Writing is idempotent per (o, d): an existing manifest is verified, not
// rewritten. A cron trigger anchors every organization through yesterday,
// catching up any days a missed run left, then verifies the chain against
// the days it signed.

import {
  canonical,
  readAuditEvents,
  toHex,
  verifyAuditChain,
  ZERO_HASH,
} from "@preprocess/db/audit";
import type { AuditRow, ChainBreak } from "@preprocess/db/audit";
import { orgId, withOrg, withoutOrg } from "@preprocess/db/client";
import type { Tx } from "@preprocess/db/client";
import {
  auditEvents,
  auditHeads,
  auditVerifications,
} from "@preprocess/db/schema/audit";
import { and, desc, eq, lt, sql } from "drizzle-orm";

import type { Env } from "./env.ts";
import { pokeSync } from "./sync/publish.ts";

export type AuditManifest = {
  v: 1;
  organizationId: string;
  day: string;
  firstSeq: number | null;
  lastSeq: number;
  count: number;
  prevHash: string;
  headHash: string;
  eventsSha256: string | null;
  signedAt: string;
  keyId: string;
  signature: string;
};

const DAY = 86_400_000;
export const dayOf = (date: Date) => date.toISOString().slice(0, 10);
const startOf = (day: string) => new Date(`${day}T00:00:00.000Z`);
const nextDay = (day: string) => dayOf(new Date(startOf(day).getTime() + DAY));
export const manifestKey = (org: string, day: string) =>
  `audit/${org}/${day.replaceAll("-", "/")}/manifest.json`;
const eventsKey = (org: string, day: string) =>
  `audit/${org}/${day.replaceAll("-", "/")}/events.ndjson`;

const base64 = (bytes: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)));
const fromBase64 = (text: string) =>
  Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
const fromHex = (hex: string) =>
  Uint8Array.from(hex.match(/../g) ?? [], (byte) => parseInt(byte, 16));
const sha256Hex = async (text: string) =>
  toHex(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)),
    ),
  );

const signingKey = (env: Env) =>
  crypto.subtle.importKey(
    "pkcs8",
    fromBase64(env.AUDIT_SIGNING_KEY),
    { name: "Ed25519" },
    true,
    ["sign"],
  );

// The public half, served at GET /v1/audit/keys so anyone can check a
// manifest without trusting us.
export const publicKeys = async (env: Env) => {
  const jwk = (await crypto.subtle.exportKey(
    "jwk",
    await signingKey(env),
  )) as JsonWebKey;
  return [{ keyId: env.AUDIT_SIGNING_KEY_ID, alg: "Ed25519", x: jwk.x! }];
};

const verifyKey = async (env: Env) => {
  const [key] = await publicKeys(env);
  return crypto.subtle.importKey(
    "jwk",
    { kty: "OKP", crv: "Ed25519", x: key!.x },
    { name: "Ed25519" },
    false,
    ["verify"],
  );
};

const unsigned = ({ signature: _s, ...rest }: AuditManifest) => rest;

export const checkSignature = async (env: Env, manifest: AuditManifest) =>
  manifest.keyId === env.AUDIT_SIGNING_KEY_ID &&
  crypto.subtle.verify(
    "Ed25519",
    await verifyKey(env),
    fromBase64(manifest.signature),
    new TextEncoder().encode(canonical(unsigned(manifest))),
  );

const line = (row: AuditRow) =>
  canonical({
    ...row,
    prevHash: toHex(row.prevHash),
    hash: toHex(row.hash),
  });

// The last event before `before`, which is the chain's head at that moment.
const headBefore = async (tx: Tx, org: string, before: Date) => {
  const [last] = await tx
    .select({ seq: auditEvents.seq, hash: auditEvents.hash })
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.organizationId, org),
        lt(auditEvents.occurredAt, before),
      ),
    )
    .orderBy(desc(auditEvents.seq))
    .limit(1);
  return last ?? { seq: 0, hash: ZERO_HASH };
};

export const anchorDay = async (env: Env, org: string, day: string) => {
  const existing = await env.AUDIT.get(manifestKey(org, day));
  if (existing) {
    const manifest = await existing.json<AuditManifest>();
    if (!(await checkSignature(env, manifest)))
      throw new Error(`audit manifest ${org}/${day} has a bad signature`);
    return manifest;
  }

  const { events, start } = await withOrg(env, orgId(org), async (tx) => {
    const rows: AuditRow[] = [];
    let afterSeq = (await headBefore(tx, org, startOf(day))).seq;
    for (;;) {
      const page = await readAuditEvents(tx, org, {
        afterSeq,
        from: startOf(day),
        to: startOf(nextDay(day)),
      });
      rows.push(...page);
      if (page.length < 1000) break;
      afterSeq = page.at(-1)!.seq;
    }
    return { events: rows, start: await headBefore(tx, org, startOf(day)) };
  });

  const ndjson = events.map((e) => `${line(e)}\n`).join("");
  const last = events.at(-1);
  const body: Omit<AuditManifest, "signature"> = {
    v: 1,
    organizationId: org,
    day,
    firstSeq: events[0]?.seq ?? null,
    lastSeq: last?.seq ?? start.seq,
    count: events.length,
    prevHash: toHex(events[0]?.prevHash ?? start.hash),
    headHash: toHex(last?.hash ?? start.hash),
    eventsSha256: events.length ? await sha256Hex(ndjson) : null,
    signedAt: new Date().toISOString(),
    keyId: env.AUDIT_SIGNING_KEY_ID,
  };
  const signature = base64(
    await crypto.subtle.sign(
      "Ed25519",
      await signingKey(env),
      new TextEncoder().encode(canonical(body)),
    ),
  );
  const manifest: AuditManifest = { ...body, signature };
  if (events.length)
    await env.AUDIT.put(eventsKey(org, day), ndjson, {
      httpMetadata: { contentType: "application/x-ndjson" },
    });
  await env.AUDIT.put(manifestKey(org, day), JSON.stringify(manifest), {
    httpMetadata: { contentType: "application/json" },
  });
  return manifest;
};

// Anchors one organization from the day after its last anchor (or its first
// event) through `through`, recording progress on its head row.
export const anchorOrganization = async (
  env: Env,
  org: string,
  through: string,
) => {
  const { anchoredThrough, firstDay } = await withOrg(
    env,
    orgId(org),
    async (tx) => {
      const [head] = await tx
        .select({ anchoredThrough: auditHeads.anchoredThrough })
        .from(auditHeads);
      const [first] = await readAuditEvents(tx, org, { limit: 1 });
      return {
        anchoredThrough: head?.anchoredThrough ?? null,
        firstDay: first ? first.occurredAt.slice(0, 10) : null,
      };
    },
  );
  let day = anchoredThrough ? nextDay(anchoredThrough) : firstDay;
  const anchored: string[] = [];
  while (day && day <= through) {
    await anchorDay(env, org, day);
    const done = day;
    await withOrg(env, orgId(org), (tx) =>
      tx
        .update(auditHeads)
        .set({ anchoredThrough: done })
        .where(eq(auditHeads.organizationId, org)),
    );
    anchored.push(day);
    day = nextDay(day);
  }
  return anchored;
};

export type Verification = {
  ok: boolean;
  checkedThroughSeq: number;
  checkedThroughDay: string | null;
  anchorsChecked: number;
  firstBreak?: {
    seq: number;
    reason: ChainBreak["reason"];
    day: string | null;
  };
};

// Checks the chain from the last day verified (its signed head, which is
// trusted) through the newest signed day, and each new day's manifest
// against the events. A break keeps the last good day, so the next run walks
// from there again and clears the break once the chain agrees. Returns null
// before the organization's first signed day.
export const verifyOrganization = async (
  env: Env,
  org: string,
): Promise<Verification | null> => {
  const { stored, through, firstDay } = await withOrg(
    env,
    orgId(org),
    async (tx) => {
      const [stored] = await tx.select().from(auditVerifications);
      const [head] = await tx
        .select({ anchoredThrough: auditHeads.anchoredThrough })
        .from(auditHeads);
      const [first] = await readAuditEvents(tx, org, { limit: 1 });
      return {
        stored,
        through: head?.anchoredThrough ?? null,
        firstDay: first ? first.occurredAt.slice(0, 10) : null,
      };
    },
  );
  if (!through || !firstDay) return null;

  const goodDay = stored?.checkedThroughDay ?? null;
  const base = goodDay ? (stored?.anchorsChecked ?? 0) : 0;
  const broken = (
    checkedThroughSeq: number,
    anchorsChecked: number,
    firstBreak: NonNullable<Verification["firstBreak"]>,
  ): Verification => ({
    ok: false,
    checkedThroughSeq,
    checkedThroughDay: goodDay,
    anchorsChecked: base + anchorsChecked,
    firstBreak,
  });

  let from = { seq: 0, hash: ZERO_HASH };
  if (goodDay) {
    const trusted = await (
      await env.AUDIT.get(manifestKey(org, goodDay))
    )?.json<AuditManifest>();
    if (!trusted)
      return broken(stored?.checkedThroughSeq ?? 0, 0, {
        seq: 0,
        reason: "anchor_missing",
        day: goodDay,
      });
    if (!(await checkSignature(env, trusted)))
      return broken(stored?.checkedThroughSeq ?? 0, 0, {
        seq: trusted.lastSeq,
        reason: "anchor_mismatch",
        day: goodDay,
      });
    from = { seq: trusted.lastSeq, hash: fromHex(trusted.headHash) };
  }

  const heads = new Map<number, string>([[from.seq, toHex(from.hash)]]);
  const { chain, breakDay } = await withOrg(env, orgId(org), async (tx) => {
    const chain = await verifyAuditChain(tx, org, from, (row) =>
      heads.set(row.seq, toHex(row.hash)),
    );
    if (!chain.firstBreak) return { chain, breakDay: null };
    const { seq } = chain.firstBreak;
    const rows = await readAuditEvents(tx, org, {
      seqs: [seq, chain.checkedThroughSeq],
    });
    const at = rows.find((row) => row.seq === seq) ?? rows[0];
    return { chain, breakDay: at ? at.occurredAt.slice(0, 10) : null };
  });
  if (chain.firstBreak)
    return broken(chain.checkedThroughSeq, 0, {
      ...chain.firstBreak,
      day: breakDay,
    });

  let anchorsChecked = 0;
  for (
    let day = goodDay ? nextDay(goodDay) : firstDay;
    day <= through;
    day = nextDay(day)
  ) {
    const manifest = await (
      await env.AUDIT.get(manifestKey(org, day))
    )?.json<AuditManifest>();
    if (!manifest)
      return broken(chain.checkedThroughSeq, anchorsChecked, {
        seq: 0,
        reason: "anchor_missing",
        day,
      });
    const expected =
      manifest.lastSeq === 0 ? toHex(ZERO_HASH) : heads.get(manifest.lastSeq);
    if (
      !(await checkSignature(env, manifest)) ||
      expected !== manifest.headHash
    )
      return broken(chain.checkedThroughSeq, anchorsChecked, {
        seq: manifest.lastSeq,
        reason: "anchor_mismatch",
        day,
      });
    anchorsChecked++;
  }
  return {
    ok: true,
    checkedThroughSeq: chain.checkedThroughSeq,
    checkedThroughDay: through,
    anchorsChecked: base + anchorsChecked,
  };
};

// Verifies one organization and keeps the result for the audit log page and
// the Owners' notice. A break is a result, not an error.
export const recordVerification = async (env: Env, org: string) => {
  const result = await verifyOrganization(env, org);
  if (!result) return null;
  const stored = {
    verifiedAt: new Date(),
    ok: result.ok,
    checkedThroughSeq: result.checkedThroughSeq,
    checkedThroughDay: result.checkedThroughDay,
    anchorsChecked: result.anchorsChecked,
    breakSeq: result.firstBreak?.seq ?? null,
    breakReason: result.firstBreak?.reason ?? null,
    breakDay: result.firstBreak?.day ?? null,
  };
  await withOrg(env, orgId(org), (tx) =>
    tx
      .insert(auditVerifications)
      .values({ organizationId: org, ...stored })
      .onConflictDoUpdate({
        target: auditVerifications.organizationId,
        set: stored,
      }),
  );
  await pokeSync(env, org, ["settings:audit-logs"]);
  return result;
};

// One organization's part of the cron job: anchor it through `through`,
// then verify it unless it was deleted. Verification never fails the job: a
// break is recorded as a result, and an error is logged.
export const anchorAndVerify = async (
  env: Env,
  org: string,
  through: string,
  deleted: boolean,
) => {
  try {
    return await anchorOrganization(env, org, through);
  } finally {
    if (!deleted)
      await recordVerification(env, org).catch((error: unknown) =>
        console.error(
          JSON.stringify({
            job: "audit-verify",
            organizationId: org,
            error: String(error),
          }),
        ),
      );
  }
};

// Organizations anchored at once. Each holds a database connection while it
// works, so the cron uses at most this many however many organizations exist.
const ANCHOR_CONCURRENCY = 4;

// The cron job: every organization with a chain, live or deleted, through
// yesterday. A deleted organization stops after the day it was deleted.
export const anchorAll = async (env: Env, now: Date) => {
  const yesterday = dayOf(new Date(now.getTime() - DAY));
  const heads = await withoutOrg(
    env,
    "audit anchor: list every organization's chain",
    (tx) =>
      tx.execute<{ organization_id: string; deleted_at: Date | null }>(sql`
        select h.organization_id, d.deleted_at
          from audit_heads h left join deleted_organizations d using (organization_id)
         where h.anchored_through is null or h.anchored_through < ${yesterday}`),
  );
  const results: PromiseSettledResult<string[]>[] = [];
  let next = 0;
  await Promise.all(
    Array.from(
      { length: Math.min(ANCHOR_CONCURRENCY, heads.rows.length) },
      async () => {
        for (let i = next++; i < heads.rows.length; i = next++) {
          const h = heads.rows[i]!;
          try {
            results[i] = {
              status: "fulfilled",
              value: await anchorAndVerify(
                env,
                h.organization_id,
                h.deleted_at && dayOf(new Date(h.deleted_at)) < yesterday
                  ? dayOf(new Date(h.deleted_at))
                  : yesterday,
                h.deleted_at !== null,
              ),
            };
          } catch (reason) {
            results[i] = { status: "rejected", reason };
          }
        }
      },
    ),
  );
  for (const [i, result] of results.entries())
    if (result.status === "rejected")
      console.error(
        JSON.stringify({
          job: "audit-anchor",
          organizationId: heads.rows[i]?.organization_id,
          error: String(result.reason),
        }),
      );
  return results;
};
