import * as Cloudflare from "@alchemy.run/cloudflare";

/** The D1 database the CaseIndex projection writes and the list queries read. */
export const CasesDatabase = Cloudflare.D1.Database("CasesDatabase", { migrations: "migrations/cases" });
