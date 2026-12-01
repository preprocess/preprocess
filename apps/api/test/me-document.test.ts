// GET /v1/me/document (PRE-197): the app's one read per document. Each part
// must be exactly what the route the app read it from before answers for the
// same person, so nobody sees more or less than they did. Autumn's API is
// stubbed; nothing here leaves the test.

import { afterEach, describe, expect, it, vi } from "vitest";

import type { Env } from "../src/env.ts";
import {
  addMember,
  Client,
  createOrganization,
  signUp,
  testEnv,
} from "./helpers.ts";

type Document = {
  session: {
    session: { activeOrganizationId?: string | null };
    user: { id: string };
  } | null;
  organizations: { id: string; name: string }[];
  checkout: string | null;
};

const CHECKOUT_URL = "https://checkout.stripe.com/c/pay/cs_test_document";
let calls: { route: string; body: Record<string, unknown> }[] = [];

const stubAutumn = () =>
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname !== "api.useautumn.com")
      throw new Error(`unexpected fetch to ${url.hostname}`);
    const route = url.pathname.replace("/v1/", "");
    const body = JSON.parse(
      typeof init?.body === "string" ? init.body : "{}",
    ) as Record<string, unknown>;
    calls.push({ route, body });
    const json = (value: unknown) =>
      Promise.resolve(
        new Response(JSON.stringify(value), {
          headers: { "content-type": "application/json" },
        }),
      );
    if (route === "customers.get_or_create")
      return json({
        id: body.customer_id,
        subscriptions: [],
        flags: {},
        balances: {},
      });
    if (route === "billing.setup_payment") return json({ url: CHECKOUT_URL });
    return json({});
  });

const env: Env = testEnv({
  AUTUMN_SECRET_KEY: "am_sk_test_stub",
  APP_URL: "https://app.example.test",
});

afterEach(() => {
  vi.restoreAllMocks();
  calls = [];
  delete env.BILLING_ENFORCED_ORGS;
});

const read = (client: Client, redirect?: string) =>
  client.call<Document>(
    redirect === undefined
      ? "/v1/me/document"
      : `/v1/me/document?redirect=${encodeURIComponent(redirect)}`,
  );

// What the app read before, one route at a time.
const separately = async (client: Client) => {
  const session = await client.call("/api/auth/get-session");
  const organizations = await client.call<{ id: string; name: string }[]>(
    "/api/auth/organization/list",
  );
  return {
    session: session.body,
    organizations: organizations.body
      .map(({ id, name }) => ({ id, name }))
      .sort((left, right) => left.name.localeCompare(right.name)),
  };
};

describe("GET /v1/me/document", () => {
  it("is a null session, no organizations and no checkout when signed out", async () => {
    const response = await read(new Client(env), "/cases");
    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      session: null,
      organizations: [],
      checkout: null,
    });
  });

  it("is the session with no organizations and no checkout for someone in none", async () => {
    const person = await signUp("Nobody", env);
    const response = await read(person.client, "/");
    expect(response.status).toBe(200);
    expect(response.body.session?.user.id).toBe(person.userId);
    expect(response.body.session?.session.activeOrganizationId ?? null).toBe(
      null,
    );
    expect(response.body).toMatchObject({ organizations: [], checkout: null });
    expect(response.body).toEqual({
      ...(await separately(person.client)),
      checkout: null,
    });
  });

  it("sends the Owner to checkout once billing holds and there is no plan, returning to the page", async () => {
    const owner = await signUp("Docowner", env);
    const org = await createOrganization(owner.client, "Docco");
    stubAutumn();
    env.BILLING_ENFORCED_ORGS = org;

    const response = await read(owner.client, "/cases?view=open");
    expect(response.status).toBe(200);
    expect(response.body.session?.session.activeOrganizationId).toBe(org);
    expect(response.body.organizations).toEqual([{ id: org, name: "Docco" }]);
    expect(response.body.checkout).toBe(CHECKOUT_URL);
    expect(
      calls.find((c) => c.route === "billing.setup_payment")?.body.success_url,
    ).toBe("https://app.example.test/cases?view=open");
    expect(response.body).toEqual({
      ...(await separately(owner.client)),
      checkout: CHECKOUT_URL,
    });

    // Another host in redirect returns to this app's root instead.
    calls = [];
    await read(owner.client, "//evil.example/x");
    expect(
      calls.find((c) => c.route === "billing.setup_payment")?.body.success_url,
    ).toBe("https://app.example.test/");

    // Without a page, as on the name and onboarding steps, nothing is started.
    calls = [];
    expect((await read(owner.client)).body.checkout).toBeNull();
    expect(calls.some((c) => c.route === "billing.setup_payment")).toBe(false);
  });

  it("has no checkout for a member, as GET /billing/required says", async () => {
    const owner = await signUp("Gateowner", env);
    const org = await createOrganization(owner.client, "Gatedoc");
    const member = await addMember(owner.client, org, "Gate Member");
    stubAutumn();
    env.BILLING_ENFORCED_ORGS = org;
    await member.client.call("/api/auth/organization/set-active", {
      body: { organizationId: org },
    });

    expect(
      (await member.client.call(`/v1/orgs/${org}/billing/required`)).body,
    ).toEqual({ required: false });
    calls = [];
    const response = await read(member.client, "/");
    expect(response.status).toBe(200);
    expect(response.body.session?.session.activeOrganizationId).toBe(org);
    expect(response.body.checkout).toBeNull();
    expect(calls.some((c) => c.route === "billing.setup_payment")).toBe(false);
    expect(response.body).toEqual({
      ...(await separately(member.client)),
      checkout: null,
    });
  });

  it("lists only the caller's own organizations", async () => {
    const a = await signUp("Isoa", env);
    const alpha = await createOrganization(a.client, "Isoalpha");
    const b = await signUp("Isob", env);
    const bravo = await createOrganization(b.client, "Isobravo");
    const both = await addMember(a.client, alpha, "Iso Both");
    const invited = await b.client.call<{ id: string }>(
      "/api/auth/organization/invite-member",
      { body: { email: both.email, role: "member", organizationId: bravo } },
    );
    await both.client.call("/api/auth/organization/accept-invitation", {
      body: { invitationId: invited.body.id },
    });

    // No page, so no checkout is looked up and nothing leaves the test.
    expect((await read(a.client)).body.organizations).toEqual([
      { id: alpha, name: "Isoalpha" },
    ]);
    expect((await read(b.client)).body.organizations).toEqual([
      { id: bravo, name: "Isobravo" },
    ]);
    const shared = await read(both.client);
    expect(shared.body.organizations).toEqual([
      { id: alpha, name: "Isoalpha" },
      { id: bravo, name: "Isobravo" },
    ]);
    expect(shared.body.session?.user.id).toBe(both.userId);
  });
});
