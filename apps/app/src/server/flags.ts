// Flags for trying a change on test organizations before everyone gets it.
// FLAG_ORGS, an App Worker variable (infra/src/stages.ts), maps a flag's name
// to the organizations it is on for, as JSON: {"page-folds":["org_…"]}.
// Unset or unreadable, every flag is off, so self-hosted installs and other
// stages keep the code they had. For a listed organization only, the
// pp_flags cookie (`page-folds=off`, several comma-separated) turns a flag
// off, so one organization can measure both sides on the same deployment.
//
// A name in DEFAULT_ON is on for every organization, and the cookie still
// turns it off for a listed one. page-folds and case-room measured faster
// with the flag on (PRE-196), so they are the default; the old paths stay
// for that comparison.

export const FLAGS_COOKIE = "pp_flags";

/** Flags that are on for every organization unless a listed one opts out. */
export const DEFAULT_ON = ["page-folds", "case-room"];

const orgsFor = (flagOrgs: string | undefined, name: string): unknown => {
  if (!flagOrgs) return undefined;
  try {
    return (JSON.parse(flagOrgs) as Record<string, unknown> | null)?.[name];
  } catch {
    return undefined;
  }
};

/** Whether flag `name` is on for `org`, given the request's pp_flags cookie. */
export function flagOn(
  env: { FLAG_ORGS?: string },
  org: string,
  name: string,
  cookie?: string,
): boolean {
  const orgs = orgsFor(env.FLAG_ORGS, name);
  const listed =
    Array.isArray(orgs) && (orgs.includes("*") || orgs.includes(org));
  if (!listed && !DEFAULT_ON.includes(name)) return false;
  // The cookie opts a listed organization out, and no one else.
  if (!listed) return true;
  return !(cookie ?? "")
    .split(",")
    .some((setting) => setting.trim() === `${name}=off`);
}
