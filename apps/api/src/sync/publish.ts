// After a commit that may have changed synced rows or who may see them: tell
// the organization's sync object to pull. The change itself is already in
// Postgres with its version, so a poke that fails only delays it until the
// next poke or the object's alarm (design doc 11). Never throws.

import type { Env } from "../env.ts";
import { reportSync } from "./health.ts";
import { orgSync } from "./org-sync.ts";

export const pokeSync = async (env: Env, org: string) => {
  try {
    await orgSync(env, org).poke(org);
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
