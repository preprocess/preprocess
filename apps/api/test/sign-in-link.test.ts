// The sign-in link is printed only by the local development sink. Production,
// staging, previews and self-hosted installs never print it.

import { afterEach, describe, expect, it, vi } from "vitest";

import { sendMagicLinkEmail } from "../src/email.ts";
import { sent, testEnv } from "./helpers.ts";

const message = {
  email: "ada@example.test",
  url: "https://app.example.test/api/auth/magic-link/verify?token=abc123",
};

describe("sign-in link printing", () => {
  afterEach(() => vi.restoreAllMocks());

  it("prints the link on its own labelled line in development", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await sendMagicLinkEmail(testEnv({ STAGE: "development" }), message);
    expect(log).toHaveBeenCalledWith(`SIGN-IN LINK: ${message.url}`);
  });

  it.each(["production", "staging", "pr-12", "selfhost"])(
    "never prints the link on %s",
    async (stage) => {
      const log = vi.spyOn(console, "log").mockImplementation(() => {});
      await sendMagicLinkEmail(testEnv({ STAGE: stage }), message);
      expect(sent.at(-1)?.text).toContain(message.url);
      expect(log.mock.calls.flat().join("\n")).not.toContain(message.url);
    },
  );
});
