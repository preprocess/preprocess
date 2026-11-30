// orgCaller (caller.ts): which requests open the membership transaction
// alongside the session read, and that the answers stay the same either way.

import { describe, expect, it } from "vitest";

import { readsInParallel } from "../src/caller.ts";
import { Client, createOrganization, signUp } from "./helpers.ts";

const withCookie = (cookie: string) =>
  new Request("https://app.test/v1/orgs/org_x/groups", { headers: { cookie } });

describe("orgCaller", { timeout: 30_000 }, () => {
  it("reads the membership alongside the session only for a session cookie or a bearer token", () => {
    expect(
      readsInParallel(withCookie("better-auth.session_token=abc"), null),
    ).toBe(true);
    expect(
      readsInParallel(
        withCookie("__Secure-better-auth.session_token=abc"),
        null,
      ),
    ).toBe(true);
    expect(readsInParallel(withCookie("theme=dark; ph_id=1"), null)).toBe(
      false,
    );
    expect(readsInParallel(withCookie(""), "pp_abc")).toBe(true);
    expect(readsInParallel(withCookie(""), "session-token")).toBe(true);
  });

  it("keeps a valid session on the parallel path, and answers it as before", async () => {
    const { client } = await signUp("Pia");
    const org = await createOrganization(client, "Parallel");
    expect(readsInParallel(withCookie(client.cookie), null)).toBe(true);
    expect((await client.call(`/v1/orgs/${org}/groups`)).status).toBe(200);

    const other = await signUp("Oto");
    expect((await other.client.call(`/v1/orgs/${org}/groups`)).status).toBe(
      403,
    );
  });

  it("keeps a valid API key on its own path, and answers it as before", async () => {
    const { client } = await signUp("Kip");
    const org = await createOrganization(client, "Keyed");
    const { key } = (
      await client.call<{ key: string }>("/api/auth/api-key/create", {
        body: { name: "k", organizationId: org },
      })
    ).body;
    const keyed = new Client(client.environment, {
      authorization: `Bearer ${key}`,
    });
    expect(readsInParallel(withCookie(""), key)).toBe(true);
    expect((await keyed.call(`/v1/orgs/${org}/groups`)).status).toBe(200);
  });

  it("answers 401 for a junk session cookie, a cookie without a session, and a junk key", async () => {
    const { client } = await signUp("Jun");
    const org = await createOrganization(client, "Junk");
    const as = (headers: Record<string, string>) =>
      new Client(client.environment, headers).call(`/v1/orgs/${org}/groups`);
    expect(
      (await as({ cookie: "better-auth.session_token=junk.sig" })).status,
    ).toBe(401);
    expect((await as({ cookie: "theme=dark" })).status).toBe(401);
    expect((await as({ authorization: "Bearer pp_junk" })).status).toBe(401);
    expect((await as({})).status).toBe(401);
  });
});
