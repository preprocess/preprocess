// The organization this tab shows, sent with every server function call so a
// loader can address /v1/orgs/{org} without first asking the API for the
// session. The API still checks the caller's membership on every call.

export const ACTIVE_ORGANIZATION_HEADER = "x-preprocess-organization";

// Browser only: on the server this module is shared by every request.
const inBrowser = typeof document !== "undefined";
let current: string | null = null;

export const setActiveOrganization = (id: string | null) => {
  if (inBrowser) current = id;
};

// The tab's organization in the browser; null on the server.
export const activeOrganization = () => (inBrowser ? current : null);

export const activeOrganizationHeaders = (): Record<string, string> =>
  inBrowser && current ? { [ACTIVE_ORGANIZATION_HEADER]: current } : {};
