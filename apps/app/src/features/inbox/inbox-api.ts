import { createServerFn } from "@tanstack/react-start";

const READ_BATCH = 500;

/**
 * Marks these items read (POST /v1/orgs/{org}/inbox/read), for the live inbox, which
 * already shows them read: live sync brings the rows, so nothing reloads.
 */
export const markApiInboxKeysRead = createServerFn({ method: "POST" })
  .validator((keys: readonly string[]) => keys)
  .handler(async ({ data: keys }) => {
    const { activeOrgPath, apiRequest } =
      await import("../../server/api.server");
    const path = await activeOrgPath("/inbox/read");
    for (let start = 0; start < keys.length; start += READ_BATCH) {
      const response = await apiRequest(path, {
        method: "POST",
        body: JSON.stringify({ keys: keys.slice(start, start + READ_BATCH) }),
      });
      await response.body?.cancel();
      if (!response.ok) throw new Error(`POST /inbox/read: ${response.status}`);
    }
  });
