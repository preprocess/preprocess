import { relations, sql } from "drizzle-orm";
import {
  sqliteTable,
  text,
  integer,
  index,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

export const user = sqliteTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: integer("emailVerified", { mode: "boolean" })
    .default(false)
    .notNull(),
  image: text("image"),
  createdAt: integer("createdAt", { mode: "timestamp_ms" })
    .default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
    .notNull(),
  updatedAt: integer("updatedAt", { mode: "timestamp_ms" })
    .default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
    .$onUpdate(() => /* @__PURE__ */ new Date())
    .notNull(),
  deactivatedAt: integer("deactivatedAt", { mode: "timestamp_ms" }),
  firstName: text("firstName"),
  lastName: text("lastName"),
  emailNotifications: integer("emailNotifications", {
    mode: "boolean",
  }).default(true),
});

export const session = sqliteTable(
  "session",
  {
    id: text("id").primaryKey(),
    expiresAt: integer("expiresAt", { mode: "timestamp_ms" }).notNull(),
    token: text("token").notNull().unique(),
    createdAt: integer("createdAt", { mode: "timestamp_ms" })
      .default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
      .notNull(),
    updatedAt: integer("updatedAt", { mode: "timestamp_ms" })
      .$onUpdate(() => /* @__PURE__ */ new Date())
      .notNull(),
    ipAddress: text("ipAddress"),
    userAgent: text("userAgent"),
    userId: text("userId")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    activeOrganizationId: text("activeOrganizationId"),
    signInMethod: text("signInMethod"),
  },
  (table) => [index("session_userId_idx").on(table.userId)],
);

export const account = sqliteTable(
  "account",
  {
    id: text("id").primaryKey(),
    accountId: text("accountId").notNull(),
    providerId: text("providerId").notNull(),
    userId: text("userId")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    accessToken: text("accessToken"),
    refreshToken: text("refreshToken"),
    idToken: text("idToken"),
    accessTokenExpiresAt: integer("accessTokenExpiresAt", {
      mode: "timestamp_ms",
    }),
    refreshTokenExpiresAt: integer("refreshTokenExpiresAt", {
      mode: "timestamp_ms",
    }),
    scope: text("scope"),
    password: text("password"),
    createdAt: integer("createdAt", { mode: "timestamp_ms" })
      .default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
      .notNull(),
    updatedAt: integer("updatedAt", { mode: "timestamp_ms" })
      .$onUpdate(() => /* @__PURE__ */ new Date())
      .notNull(),
  },
  (table) => [index("account_userId_idx").on(table.userId)],
);

export const verification = sqliteTable(
  "verification",
  {
    id: text("id").primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: integer("expiresAt", { mode: "timestamp_ms" }).notNull(),
    createdAt: integer("createdAt", { mode: "timestamp_ms" })
      .default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
      .notNull(),
    updatedAt: integer("updatedAt", { mode: "timestamp_ms" })
      .default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
      .$onUpdate(() => /* @__PURE__ */ new Date())
      .notNull(),
  },
  (table) => [index("verification_identifier_idx").on(table.identifier)],
);

export const organization = sqliteTable("organization", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  logo: text("logo"),
  createdAt: integer("createdAt", { mode: "timestamp_ms" }).notNull(),
  metadata: text("metadata"),
  createdBy: text("createdBy"),
});

export const member = sqliteTable(
  "member",
  {
    id: text("id").primaryKey(),
    organizationId: text("organizationId")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    userId: text("userId")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    role: text("role").default("member").notNull(),
    createdAt: integer("createdAt", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    index("member_organizationId_idx").on(table.organizationId),
    index("member_userId_idx").on(table.userId),
  ],
);

export const invitation = sqliteTable(
  "invitation",
  {
    id: text("id").primaryKey(),
    organizationId: text("organizationId")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    role: text("role"),
    status: text("status").default("pending").notNull(),
    expiresAt: integer("expiresAt", { mode: "timestamp_ms" }).notNull(),
    createdAt: integer("createdAt", { mode: "timestamp_ms" })
      .default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
      .notNull(),
    inviterId: text("inviterId")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
  },
  (table) => [
    index("invitation_organizationId_idx").on(table.organizationId),
    index("invitation_email_idx").on(table.email),
  ],
);

export const apikey = sqliteTable(
  "apikey",
  {
    id: text("id").primaryKey(),
    configId: text("configId").default("default").notNull(),
    name: text("name"),
    start: text("start"),
    referenceId: text("referenceId").notNull(),
    prefix: text("prefix"),
    key: text("key").notNull(),
    refillInterval: integer("refillInterval"),
    refillAmount: integer("refillAmount"),
    lastRefillAt: integer("lastRefillAt", { mode: "timestamp_ms" }),
    enabled: integer("enabled", { mode: "boolean" }).default(true),
    rateLimitEnabled: integer("rateLimitEnabled", { mode: "boolean" }).default(
      true,
    ),
    rateLimitTimeWindow: integer("rateLimitTimeWindow").default(86400000),
    rateLimitMax: integer("rateLimitMax").default(10),
    requestCount: integer("requestCount").default(0),
    remaining: integer("remaining"),
    lastRequest: integer("lastRequest", { mode: "timestamp_ms" }),
    expiresAt: integer("expiresAt", { mode: "timestamp_ms" }),
    createdAt: integer("createdAt", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updatedAt", { mode: "timestamp_ms" }).notNull(),
    permissions: text("permissions"),
    metadata: text("metadata"),
  },
  (table) => [
    index("apikey_configId_idx").on(table.configId),
    index("apikey_referenceId_idx").on(table.referenceId),
    index("apikey_key_idx").on(table.key),
  ],
);

export const deviceCode = sqliteTable(
  "deviceCode",
  {
    id: text("id").primaryKey(),
    deviceCode: text("deviceCode").notNull(),
    userCode: text("userCode").notNull(),
    userId: text("userId"),
    expiresAt: integer("expiresAt", { mode: "timestamp_ms" }).notNull(),
    status: text("status").notNull(),
    lastPolledAt: integer("lastPolledAt", { mode: "timestamp_ms" }),
    pollingInterval: integer("pollingInterval"),
    clientId: text("clientId"),
    scope: text("scope"),
  },
  (table) => [
    uniqueIndex("deviceCode_deviceCode_uidx").on(table.deviceCode),
    uniqueIndex("deviceCode_userCode_uidx").on(table.userCode),
  ],
);

export const ssoProvider = sqliteTable("ssoProvider", {
  id: text("id").primaryKey(),
  issuer: text("issuer").notNull(),
  oidcConfig: text("oidcConfig"),
  samlConfig: text("samlConfig"),
  userId: text("userId")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  providerId: text("providerId").notNull().unique(),
  organizationId: text("organizationId"),
  domain: text("domain").notNull(),
  domainVerified: integer("domainVerified", { mode: "boolean" }),
  enforced: integer("enforced", { mode: "boolean" }).default(false),
  jit: integer("jit", { mode: "boolean" }).default(true),
  metadataUrl: text("metadataUrl"),
  metadataReadAt: integer("metadataReadAt", { mode: "timestamp_ms" }),
  certificateExpiresAt: integer("certificateExpiresAt", {
    mode: "timestamp_ms",
  }),
  defaultGroupId: text("defaultGroupId"),
  testId: text("testId"),
  testStartedBy: text("testStartedBy"),
  testStartedAt: integer("testStartedAt", { mode: "timestamp_ms" }),
  lastTest: text("lastTest"),
});

export const scimManagedConnection = sqliteTable(
  "scimManagedConnection",
  {
    id: text("id").primaryKey(),
    creationRequestId: text("creationRequestId").notNull().unique(),
    connectionId: text("connectionId").notNull().unique(),
    provisioningDomainId: text("provisioningDomainId").notNull(),
    status: text("status").notNull(),
    revision: integer("revision").notNull(),
    createdAt: integer("createdAt", { mode: "timestamp_ms" }).notNull(),
    createdBy: text("createdBy").notNull(),
    decommissionStartedAt: integer("decommissionStartedAt", {
      mode: "timestamp_ms",
    }),
    decommissionStartedBy: text("decommissionStartedBy"),
    decommissionedAt: integer("decommissionedAt", { mode: "timestamp_ms" }),
    decommissionedBy: text("decommissionedBy"),
  },
  (table) => [
    index("scimManagedConnection_provisioningDomainId_idx").on(
      table.provisioningDomainId,
    ),
  ],
);

export const scimManagedCredential = sqliteTable(
  "scimManagedCredential",
  {
    id: text("id").primaryKey(),
    connectionRecordId: text("connectionRecordId")
      .notNull()
      .references(() => scimManagedConnection.id, { onDelete: "cascade" }),
    credentialId: text("credentialId").notNull().unique(),
    tokenDigest: text("tokenDigest").notNull(),
    hashVersion: text("hashVersion").notNull(),
    activeSlotKey: text("activeSlotKey").notNull().unique(),
    status: text("status").notNull(),
    serializedScopes: text("serializedScopes").notNull(),
    expiresAt: integer("expiresAt", { mode: "timestamp_ms" }).notNull(),
    createdAt: integer("createdAt", { mode: "timestamp_ms" }).notNull(),
    createdBy: text("createdBy").notNull(),
    lastUsedAt: integer("lastUsedAt", { mode: "timestamp_ms" }),
    revokedAt: integer("revokedAt", { mode: "timestamp_ms" }),
    revokedBy: text("revokedBy"),
    decommissionedAt: integer("decommissionedAt", { mode: "timestamp_ms" }),
  },
  (table) => [
    index("scimManagedCredential_connectionRecordId_idx").on(
      table.connectionRecordId,
    ),
  ],
);

export const scimManagedConnectionEvent = sqliteTable(
  "scimManagedConnectionEvent",
  {
    id: text("id").primaryKey(),
    connectionRecordId: text("connectionRecordId")
      .notNull()
      .references(() => scimManagedConnection.id, { onDelete: "cascade" }),
    eventKey: text("eventKey").notNull().unique(),
    sequence: integer("sequence").notNull(),
    type: text("type").notNull(),
    actorId: text("actorId").notNull(),
    credentialId: text("credentialId"),
    createdAt: integer("createdAt", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    index("scimManagedConnectionEvent_connectionRecordId_idx").on(
      table.connectionRecordId,
    ),
  ],
);

export const scimConnectionBinding = sqliteTable(
  "scimConnectionBinding",
  {
    id: text("id").primaryKey(),
    connectionId: text("connectionId").notNull(),
    connectionKey: text("connectionKey").notNull().unique(),
    provisioningDomainId: text("provisioningDomainId").notNull(),
    createdAt: integer("createdAt", { mode: "timestamp_ms" }).notNull(),
    decommissionedAt: integer("decommissionedAt", { mode: "timestamp_ms" }),
    decommissionStatus: text("decommissionStatus").default("active").notNull(),
    decommissionCursorUserId: text("decommissionCursorUserId"),
    decommissionReconciledUserCount: integer("decommissionReconciledUserCount")
      .default(0)
      .notNull(),
    decommissionBatchCount: integer("decommissionBatchCount")
      .default(0)
      .notNull(),
    decommissionRevision: integer("decommissionRevision").default(0).notNull(),
    decommissionCompletedAt: integer("decommissionCompletedAt", {
      mode: "timestamp_ms",
    }),
    decommissionLeaseId: text("decommissionLeaseId"),
    decommissionLeaseExpiresAt: integer("decommissionLeaseExpiresAt", {
      mode: "timestamp_ms",
    }),
  },
  (table) => [
    index("scimConnectionBinding_connectionId_idx").on(table.connectionId),
  ],
);

export const scimIdentityTombstone = sqliteTable(
  "scimIdentityTombstone",
  {
    id: text("id").primaryKey(),
    connectionId: text("connectionId").notNull(),
    provisioningDomainId: text("provisioningDomainId").notNull(),
    externalId: text("externalId").notNull(),
    externalIdKey: text("externalIdKey").notNull().unique(),
    userId: text("userId")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    profile: text("profile").notNull(),
    deletedAt: integer("deletedAt", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    index("scimIdentityTombstone_connectionId_idx").on(table.connectionId),
    index("scimIdentityTombstone_provisioningDomainId_idx").on(
      table.provisioningDomainId,
    ),
    index("scimIdentityTombstone_userId_idx").on(table.userId),
  ],
);

export const scimSubject = sqliteTable(
  "scimSubject",
  {
    id: text("id").primaryKey(),
    userId: text("userId")
      .notNull()
      .unique()
      .references(() => user.id, { onDelete: "cascade" }),
    profileSourceId: text("profileSourceId"),
    revision: integer("revision").notNull(),
    createdAt: integer("createdAt", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updatedAt", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    index("scimSubject_profileSourceId_idx").on(table.profileSourceId),
  ],
);

export const scimUser = sqliteTable(
  "scimUser",
  {
    id: text("id").primaryKey(),
    connectionId: text("connectionId").notNull(),
    provisioningDomainId: text("provisioningDomainId").notNull(),
    userId: text("userId")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    connectionUserKey: text("connectionUserKey").notNull().unique(),
    userName: text("userName").notNull(),
    userNameKey: text("userNameKey").notNull().unique(),
    primaryEmail: text("primaryEmail").notNull(),
    workEmailValueIndex: text("workEmailValueIndex").notNull(),
    emailValueIndex: text("emailValueIndex").notNull(),
    displayName: text("displayName").notNull(),
    formattedName: text("formattedName").notNull(),
    givenName: text("givenName"),
    familyName: text("familyName"),
    serializedEmails: text("serializedEmails").notNull(),
    serializedAttributes: text("serializedAttributes"),
    externalId: text("externalId"),
    externalIdKey: text("externalIdKey").unique(),
    active: integer("active", { mode: "boolean" }).notNull(),
    orderKey: text("orderKey").notNull().unique(),
    createdAt: integer("createdAt", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updatedAt", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    index("scimUser_connectionId_idx").on(table.connectionId),
    index("scimUser_provisioningDomainId_idx").on(table.provisioningDomainId),
    index("scimUser_userId_idx").on(table.userId),
  ],
);

export const scimProjectionGrant = sqliteTable(
  "scimProjectionGrant",
  {
    id: text("id").primaryKey(),
    connectionId: text("connectionId").notNull(),
    provisioningDomainId: text("provisioningDomainId").notNull(),
    scimUserId: text("scimUserId")
      .notNull()
      .references(() => scimUser.id, { onDelete: "cascade" }),
    userId: text("userId")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    sourceKind: text("sourceKind").notNull(),
    sourceId: text("sourceId").notNull(),
    sourceValue: text("sourceValue"),
    role: text("role").notNull(),
    grantKey: text("grantKey").notNull().unique(),
    createdAt: integer("createdAt", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updatedAt", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    index("scimProjectionGrant_connectionId_idx").on(table.connectionId),
    index("scimProjectionGrant_provisioningDomainId_idx").on(
      table.provisioningDomainId,
    ),
    index("scimProjectionGrant_scimUserId_idx").on(table.scimUserId),
    index("scimProjectionGrant_userId_idx").on(table.userId),
  ],
);

export const scimGroup = sqliteTable(
  "scimGroup",
  {
    id: text("id").primaryKey(),
    connectionId: text("connectionId").notNull(),
    provisioningDomainId: text("provisioningDomainId").notNull(),
    revision: integer("revision").default(0).notNull(),
    displayName: text("displayName").notNull(),
    displayNameKey: text("displayNameKey").notNull().unique(),
    externalId: text("externalId"),
    externalIdKey: text("externalIdKey").unique(),
    orderKey: text("orderKey").notNull().unique(),
    createdAt: integer("createdAt", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updatedAt", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    index("scimGroup_connectionId_idx").on(table.connectionId),
    index("scimGroup_provisioningDomainId_idx").on(table.provisioningDomainId),
  ],
);

export const scimGroupMember = sqliteTable(
  "scimGroupMember",
  {
    id: text("id").primaryKey(),
    connectionId: text("connectionId").notNull(),
    groupId: text("groupId")
      .notNull()
      .references(() => scimGroup.id, { onDelete: "cascade" }),
    scimUserId: text("scimUserId")
      .notNull()
      .references(() => scimUser.id, { onDelete: "cascade" }),
    membershipKey: text("membershipKey").notNull().unique(),
    createdAt: integer("createdAt", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    index("scimGroupMember_connectionId_idx").on(table.connectionId),
    index("scimGroupMember_groupId_idx").on(table.groupId),
    index("scimGroupMember_scimUserId_idx").on(table.scimUserId),
  ],
);

export const userRelations = relations(user, ({ one, many }) => ({
  sessions: many(session),
  accounts: many(account),
  members: many(member),
  invitations: many(invitation),
  ssoProviders: many(ssoProvider),
  scimIdentityTombstones: many(scimIdentityTombstone),
  scimSubject: one(scimSubject),
  scimUsers: many(scimUser),
  scimProjectionGrants: many(scimProjectionGrant),
}));

export const sessionRelations = relations(session, ({ one }) => ({
  user: one(user, {
    fields: [session.userId],
    references: [user.id],
  }),
}));

export const accountRelations = relations(account, ({ one }) => ({
  user: one(user, {
    fields: [account.userId],
    references: [user.id],
  }),
}));

export const organizationRelations = relations(organization, ({ many }) => ({
  members: many(member),
  invitations: many(invitation),
}));

export const memberRelations = relations(member, ({ one }) => ({
  organization: one(organization, {
    fields: [member.organizationId],
    references: [organization.id],
  }),
  user: one(user, {
    fields: [member.userId],
    references: [user.id],
  }),
}));

export const invitationRelations = relations(invitation, ({ one }) => ({
  organization: one(organization, {
    fields: [invitation.organizationId],
    references: [organization.id],
  }),
  user: one(user, {
    fields: [invitation.inviterId],
    references: [user.id],
  }),
}));

export const ssoProviderRelations = relations(ssoProvider, ({ one }) => ({
  user: one(user, {
    fields: [ssoProvider.userId],
    references: [user.id],
  }),
}));

export const scimManagedConnectionRelations = relations(
  scimManagedConnection,
  ({ many }) => ({
    scimManagedCredentials: many(scimManagedCredential),
    scimManagedConnectionEvents: many(scimManagedConnectionEvent),
  }),
);

export const scimManagedCredentialRelations = relations(
  scimManagedCredential,
  ({ one }) => ({
    scimManagedConnection: one(scimManagedConnection, {
      fields: [scimManagedCredential.connectionRecordId],
      references: [scimManagedConnection.id],
    }),
  }),
);

export const scimManagedConnectionEventRelations = relations(
  scimManagedConnectionEvent,
  ({ one }) => ({
    scimManagedConnection: one(scimManagedConnection, {
      fields: [scimManagedConnectionEvent.connectionRecordId],
      references: [scimManagedConnection.id],
    }),
  }),
);

export const scimIdentityTombstoneRelations = relations(
  scimIdentityTombstone,
  ({ one }) => ({
    user: one(user, {
      fields: [scimIdentityTombstone.userId],
      references: [user.id],
    }),
  }),
);

export const scimSubjectRelations = relations(scimSubject, ({ one }) => ({
  user: one(user, {
    fields: [scimSubject.userId],
    references: [user.id],
  }),
}));

export const scimUserRelations = relations(scimUser, ({ one, many }) => ({
  user: one(user, {
    fields: [scimUser.userId],
    references: [user.id],
  }),
  scimProjectionGrants: many(scimProjectionGrant),
  scimGroupMembers: many(scimGroupMember),
}));

export const scimProjectionGrantRelations = relations(
  scimProjectionGrant,
  ({ one }) => ({
    scimUser: one(scimUser, {
      fields: [scimProjectionGrant.scimUserId],
      references: [scimUser.id],
    }),
    user: one(user, {
      fields: [scimProjectionGrant.userId],
      references: [user.id],
    }),
  }),
);

export const scimGroupRelations = relations(scimGroup, ({ many }) => ({
  scimGroupMembers: many(scimGroupMember),
}));

export const scimGroupMemberRelations = relations(
  scimGroupMember,
  ({ one }) => ({
    scimGroup: one(scimGroup, {
      fields: [scimGroupMember.groupId],
      references: [scimGroup.id],
    }),
    scimUser: one(scimUser, {
      fields: [scimGroupMember.scimUserId],
      references: [scimUser.id],
    }),
  }),
);
