// An organization can have several Owners and always keeps one (PRE-231):
// demoting, removing and leaving are refused when no other Owner would
// remain, also when two of them happen at once.

import { withoutOrg } from "@preprocess/db/client";
import { member } from "@preprocess/db/schema/auth";
import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import {
  addMember,
  type Client,
  createOrganization,
  signUp,
  testEnv,
} from "./helpers.ts";

const owners = (org: string) =>
  withoutOrg(testEnv(), "test", (tx) =>
    tx
      .select({ id: member.id, userId: member.userId })
      .from(member)
      .where(and(eq(member.organizationId, org), eq(member.role, "owner"))),
  );

const memberId = async (org: string, userId: string) => {
  const [row] = await withoutOrg(testEnv(), "test", (tx) =>
    tx
      .select({ id: member.id })
      .from(member)
      .where(and(eq(member.organizationId, org), eq(member.userId, userId))),
  );
  if (!row) throw new Error(`${userId} is not a member of ${org}`);
  return row.id;
};

const setRole = (client: Client, org: string, id: string, role: string) =>
  client.call<{ code?: string; message?: string }>(
    "/api/auth/organization/update-member-role",
    { body: { organizationId: org, memberId: id, role } },
  );

const remove = (client: Client, org: string, id: string) =>
  client.call<{ code?: string; message?: string }>(
    "/api/auth/organization/remove-member",
    { body: { organizationId: org, memberIdOrEmail: id } },
  );

const leave = (client: Client, org: string) =>
  client.call<{ code?: string; message?: string }>(
    "/api/auth/organization/leave",
    { body: { organizationId: org } },
  );

// Ada creates the organization; Bea joins as an Admin and Ada makes her an
// Owner too.
const twoOwners = async () => {
  const ada = await signUp("Ada");
  const org = await createOrganization(ada.client, "Two Owners");
  const bea = await addMember(ada.client, org, "Bea", "admin");
  const adaId = await memberId(org, ada.userId);
  const beaId = await memberId(org, bea.userId);
  const promoted = await setRole(ada.client, org, beaId, "owner");
  expect(promoted.status).toBe(200);
  return { org, ada: { ...ada, id: adaId }, bea: { ...bea, id: beaId } };
};

describe("Owners", () => {
  it("can be several, and each can step down, remove another, or leave while one remains", async () => {
    const { org, ada, bea } = await twoOwners();
    expect((await owners(org)).map((o) => o.userId).sort()).toEqual(
      [ada.userId, bea.userId].sort(),
    );

    expect((await setRole(bea.client, org, bea.id, "admin")).status).toBe(200);
    expect(await owners(org)).toEqual([{ id: ada.id, userId: ada.userId }]);

    expect((await setRole(ada.client, org, bea.id, "owner")).status).toBe(200);
    expect((await remove(ada.client, org, bea.id)).status).toBe(200);
    expect(await owners(org)).toEqual([{ id: ada.id, userId: ada.userId }]);

    const cy = await addMember(ada.client, org, "Cy", "admin");
    const cyId = await memberId(org, cy.userId);
    expect((await setRole(ada.client, org, cyId, "owner")).status).toBe(200);
    expect((await leave(ada.client, org)).status).toBe(200);
    expect(await owners(org)).toEqual([{ id: cyId, userId: cy.userId }]);

    const dee = await addMember(cy.client, org, "Dee");
    expect(
      (await remove(cy.client, org, await memberId(org, dee.userId))).status,
    ).toBe(200);
  });

  it("refuse to let the last Owner step down, be removed or leave", async () => {
    const ada = await signUp("Ada");
    const org = await createOrganization(ada.client, "One Owner");
    const adaId = await memberId(org, ada.userId);
    await addMember(ada.client, org, "Bea", "admin");

    for (const refused of [
      await setRole(ada.client, org, adaId, "admin"),
      await remove(ada.client, org, adaId),
      await leave(ada.client, org),
    ]) {
      expect(refused.status).toBe(400);
      expect(refused.body.code).toBe("LAST_OWNER");
    }
    expect(await owners(org)).toEqual([{ id: adaId, userId: ada.userId }]);
  });

  it("tell an Admin who tries to remove an Owner that only an Owner can", async () => {
    const { org, ada, bea } = await twoOwners();
    const cy = await addMember(ada.client, org, "Cy", "admin");
    const refused = await remove(cy.client, org, bea.id);
    expect(refused.status).toBe(403);
    expect(refused.body.message).toBe("Only an Owner can remove an Owner.");
    expect(await owners(org)).toHaveLength(2);
  });

  // Each pair runs at once: without the per-organization lock both requests
  // count the other Owner and both go through.
  it("keep one when two Owners demote each other at once", async () => {
    const { org, ada, bea } = await twoOwners();
    const results = await Promise.all([
      setRole(ada.client, org, bea.id, "admin"),
      setRole(bea.client, org, ada.id, "admin"),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 400]);
    expect(results.find((r) => r.status === 400)?.body.code).toBe("LAST_OWNER");
    expect(await owners(org)).toHaveLength(1);
  });

  it("keep one when two Owners remove each other at once", async () => {
    const { org, ada, bea } = await twoOwners();
    const results = await Promise.all([
      remove(ada.client, org, bea.id),
      remove(bea.client, org, ada.id),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 400]);
    expect(await owners(org)).toHaveLength(1);
  });

  it("keep one when two Owners leave at once", async () => {
    const { org, ada, bea } = await twoOwners();
    const results = await Promise.all([
      leave(ada.client, org),
      leave(bea.client, org),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 400]);
    expect(await owners(org)).toHaveLength(1);
  });
});
