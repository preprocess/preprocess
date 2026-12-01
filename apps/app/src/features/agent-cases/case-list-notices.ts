// Kept apart from list-org-cases.ts, whose server functions a unit test
// can't load.
import type { NoticeKind } from "../../lib/sync/notice";

/**
 * The notices that reload a case list: with the page folds on (the loader
 * handed over `rights`), grants and groups only, since the agents its
 * rights meet are synced rows; otherwise the agents' too.
 */
export const casesPageNotices = (loaderData: unknown): NoticeKind[] =>
  typeof loaderData === "object" &&
  loaderData !== null &&
  "rights" in loaderData
    ? ["directory", "settings:groups"]
    : ["directory", "settings:groups", "agents"];
