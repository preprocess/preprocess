// Plugin set mirroring apps/api/src/auth.ts (preprocess@58ed096): magicLink,
// organization (owner/admin/member + apiKey statements, createdBy field),
// apiKey (configId "default", prefix "pp_", references "organization",
// metadata on, rate limit off), deviceAuthorization, bearer, sso (domain
// verification, no organization provisioning, the connection fields) and
// scim (managed connections). Shared by the Worker and the CLI config.
import { apiKey } from "@better-auth/api-key";
import { scim } from "@better-auth/scim";
import { sso } from "@better-auth/sso";
import type { BetterAuthOptions } from "better-auth";
import {
  bearer,
  deviceAuthorization,
  magicLink,
  organization,
} from "better-auth/plugins";
import { createAccessControl } from "better-auth/plugins/access";
import {
  adminAc,
  defaultStatements,
  memberAc,
  ownerAc,
} from "better-auth/plugins/organization/access";

const ac = createAccessControl({
  ...defaultStatements,
  apiKey: ["create", "read", "update", "delete"],
});
const all = ["create", "read", "update", "delete"] as const;
const roles = {
  owner: ac.newRole({ ...ownerAc.statements, apiKey: [...all] }),
  admin: ac.newRole({ ...adminAc.statements, apiKey: [...all] }),
  member: ac.newRole({ ...memberAc.statements }),
};

export type SpikeHooks = {
  onMagicLink?: (email: string, token: string) => Promise<void> | void;
  apiKeyStorage?: "database" | "secondary-storage";
  scimSecret: string;
};

export const plugins = (hooks: SpikeHooks) => [
  magicLink({
    expiresIn: 15 * 60,
    async sendMagicLink({ email, token }) {
      await hooks.onMagicLink?.(email, token);
    },
  }),
  organization({
    ac,
    roles,
    invitationExpiresIn: 7 * 24 * 60 * 60,
    cancelPendingInvitationsOnReInvite: true,
    schema: {
      organization: {
        additionalFields: {
          createdBy: { type: "string", required: false, input: false },
        },
      },
    },
    async sendInvitationEmail() {},
  }),
  apiKey([
    {
      configId: "default",
      defaultPrefix: "pp_",
      references: "organization",
      enableMetadata: true,
      rateLimit: { enabled: false },
      ...(hooks.apiKeyStorage === "secondary-storage"
        ? { storage: "secondary-storage" as const, fallbackToDatabase: true }
        : {}),
    },
  ]),
  deviceAuthorization({
    verificationUri: "http://localhost:8787/device",
    validateClient: (clientId) => clientId === "preprocess-cli",
    expiresIn: "15m",
    interval: "5s",
  }),
  bearer(),
  sso({
    domainVerification: { enabled: true, tokenPrefix: "preprocess-verification" },
    organizationProvisioning: { disabled: true },
    provisionUserOnEveryLogin: true,
    saml: { requireTimestamps: true },
    schema: {
      ssoProvider: {
        additionalFields: {
          enforced: { type: "boolean", required: false, defaultValue: false, input: true },
          jit: { type: "boolean", required: false, defaultValue: true, input: true },
          metadataUrl: { type: "string", required: false, input: false },
          metadataReadAt: { type: "date", required: false, input: false },
          certificateExpiresAt: { type: "date", required: false, input: false },
          defaultGroupId: { type: "string", required: false, input: false },
          testId: { type: "string", required: false, input: false },
          testStartedBy: { type: "string", required: false, input: false },
          testStartedAt: { type: "date", required: false, input: false },
          lastTest: { type: "string", required: false, input: false },
        },
      },
    },
  }),
  scim({
    connections: [],
    managedConnections: { credentialHashSecret: hooks.scimSecret },
  }),
];

export const baseOptions = (secret: string, hooks: SpikeHooks) =>
  ({
    baseURL: "http://localhost:8787",
    secret,
    emailAndPassword: { enabled: false },
    session: {
      additionalFields: {
        signInMethod: { type: "string", required: false, input: false },
      },
    },
    user: {
      additionalFields: {
        deactivatedAt: { type: "date", required: false, input: false },
        firstName: { type: "string", required: false, input: true },
        lastName: { type: "string", required: false, input: true },
        emailNotifications: {
          type: "boolean",
          required: false,
          defaultValue: true,
          input: true,
        },
      },
    },
    plugins: plugins(hooks),
  }) satisfies BetterAuthOptions;
