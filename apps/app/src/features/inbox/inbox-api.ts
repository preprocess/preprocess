import { createServerFn } from "@tanstack/react-start";

import type { InboxLoad } from "./inbox-seed";
import { toItem, type ApiInboxItem } from "./inbox-items";
import { unreadCount } from "./notification";

/**
 * The inbox from the API (GET /v1/orgs/{org}/inbox) and its read marks.
 */

type ApiInbox = { items: ApiInboxItem[]; unread: number };

const READ_BATCH = 500;

async function inboxLoad(): Promise<InboxLoad> {
  const asOf = new Date().toISOString();
  try {
    const { activeOrgJson } = await import("../../server/api.server");
    const inbox = await activeOrgJson<ApiInbox>("/inbox");
    const items = inbox.items.map(toItem);
    return {
      items,
      unreadCount: unreadCount(items),
      nextCursor: null,
      asOf,
      loadError: false,
    };
  } catch {
    return {
      items: [],
      unreadCount: 0,
      nextCursor: null,
      asOf,
      loadError: true,
    };
  }
}

export const loadApiInbox = createServerFn({ method: "GET" }).handler(() =>
  inboxLoad(),
);

/**
 * Marks these items read (POST /inbox/read), for the live inbox, which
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
