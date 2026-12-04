// Config for the Better Auth CLI only (schema generation). D1 is reachable
// only from a Worker, so the CLI diffs the same options against an empty
// in-memory node:sqlite database, which yields the full SQLite schema.
import { DatabaseSync } from "node:sqlite";
import { betterAuth } from "better-auth";
import { baseOptions } from "./src/auth-options.ts";

const placeholder = "cli-only-placeholder-not-a-secret-000000";
export const auth = betterAuth({
  ...baseOptions(placeholder, { scimSecret: placeholder }),
  database: new DatabaseSync(":memory:"),
});
