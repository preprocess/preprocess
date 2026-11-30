// Preloading a truncated log row on hover or focus (PRE-187): one request per
// row, which the open then reads from the cache.

import { QueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";

import { preloadWholeLog, wholeLog } from "../src/features/logs/whole-log";

const ORG = "org_a";
const whole = { id: "log_1", data: { big: "x".repeat(5000) } };

const stubFetch = () => {
  const fetch = vi.fn((_url: string) => Promise.resolve(Response.json(whole)));
  vi.stubGlobal("fetch", fetch);
  return fetch;
};

afterEach(() => vi.unstubAllGlobals());

describe("preloadWholeLog", () => {
  it("fetches a truncated row once, and opening it reads the cache", async () => {
    const fetch = stubFetch();
    const client = new QueryClient();
    preloadWholeLog(client, ORG, { id: "log_1", dataTruncated: true });
    preloadWholeLog(client, ORG, { id: "log_1", dataTruncated: true });
    const opened = await client.ensureQueryData(wholeLog(ORG, "log_1"));
    expect(opened).toEqual(whole);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0]?.[0]).toBe("/v1/orgs/org_a/logs/log_1");
  });

  it("fetches nothing for a row the index holds whole", async () => {
    const fetch = stubFetch();
    const client = new QueryClient();
    preloadWholeLog(client, ORG, { id: "log_2" });
    preloadWholeLog(client, ORG, { id: "log_3", dataTruncated: false });
    await client.cancelQueries();
    expect(fetch).not.toHaveBeenCalled();
    expect(client.getQueryCache().getAll()).toHaveLength(0);
  });
});
