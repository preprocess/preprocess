// Directory sync is served under Better Auth. A session read checks this
// path without loading the SCIM plugin (scim.ts).
export const SCIM_PATH = "/api/auth/scim/v2";
