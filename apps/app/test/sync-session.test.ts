// The sync connection's answer to a socket that closed before it opened
// (a refused upgrade): signed out only when Better Auth says there is no
// session, and the session is asked only when the backoff delay goes up.

import { describe, expect, it } from "vitest";

import { upgradeRefused } from "../src/lib/sync/connection";

const answer = (status: number, body: unknown) => () =>
  Promise.resolve(new Response(JSON.stringify(body), { status }));

describe("a refused sync upgrade", () => {
  it("signs out when there is no session", async () => {
    expect(await upgradeRefused(0, answer(200, null))).toBe("signed-out");
    expect(await upgradeRefused(2, answer(401, null))).toBe("signed-out");
  });

  it("retries while the session is there", async () => {
    const session = { session: { id: "s" }, user: { id: "u" } };
    expect(await upgradeRefused(0, answer(200, session))).toBe("retry");
  });

  it("retries when it can't tell", async () => {
    expect(await upgradeRefused(0, answer(503, null))).toBe("retry");
    expect(
      await upgradeRefused(0, () => Promise.reject(new TypeError("offline"))),
    ).toBe("retry");
  });

  it("asks only when the delay goes up, never at the 30 s cap", async () => {
    let asked = 0;
    const count = () => {
      asked += 1;
      return Promise.resolve(new Response("null"));
    };
    for (let attempt = 0; attempt < 20; attempt += 1)
      await upgradeRefused(attempt, count);
    expect(asked).toBe(7);
  });
});
