// After a commit that may have changed synced rows or who may see them: tell
// the organization's sync object to pull, and what else changed (change
// notices, design doc 11). The change itself is already in Postgres, with
// its version for synced rows, so a poke that fails only delays it until
// the next poke or the object's alarm, or a notice until the page's next
// load. Never throws.

import type { ChangeKind } from "@preprocess/sync/protocol";

import type { Env } from "../env.ts";
import { reportSync } from "./health.ts";
import { orgSync } from "./org-sync.ts";

export const pokeSync = async (
  env: Env,
  org: string,
  kinds: readonly ChangeKind[] = [],
) => {
  try {
    await orgSync(env, org).poke(org, kinds);
  } catch (error) {
    console.error(
      JSON.stringify({
        event: "sync.publish_failed",
        organizationId: org,
        error: String(error),
      }),
    );
    reportSync(env, "publish_failed");
  }
};
