// CLI config for the drizzle schema of the "drizzle" variant: camelCase so
// its tables are the ones migrations/0001 (Kysely, SQLite) created.
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { baseOptions } from "./src/auth-options.ts";

const placeholder = "cli-only-placeholder-not-a-secret-000000";
export const auth = betterAuth({
  ...baseOptions(placeholder, { scimSecret: placeholder }),
  database: drizzleAdapter({} as never, { provider: "sqlite", camelCase: true }),
});
