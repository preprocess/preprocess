import { createServerFn } from "@tanstack/react-start";

import type { UserOrganization } from "../organizations/user-organization";

export type SessionUser = {
  id: string;
  name: string;
  /** Null until the person enters it; the app asks before anything else. */
  firstName: string | null;
  lastName: string | null;
  email: string;
  emailVerified: boolean;
  image: string | null;
  /** Immediate email for waits, mentions and assignments (design doc 06). */
  emailNotifications: boolean;
};

export type Session = {
  sessionId: string;
  user: SessionUser;
  organizationId: string | null;
};

type BetterAuthSession = {
  session: { id: string; activeOrganizationId?: string | null };
  user: Omit<SessionUser, "emailNotifications" | "firstName" | "lastName"> & {
    emailNotifications?: boolean | null;
    firstName?: string | null;
    lastName?: string | null;
  };
} | null;

const toSession = (body: BetterAuthSession): Session | null => {
  if (!body) return null;
  const {
    id,
    name,
    firstName,
    lastName,
    email,
    emailVerified,
    image,
    emailNotifications,
  } = body.user;
  return {
    sessionId: body.session.id,
    user: {
      id,
      name,
      firstName: firstName ?? null,
      lastName: lastName ?? null,
      email,
      emailVerified,
      image: image ?? null,
      emailNotifications: emailNotifications ?? true,
    },
    organizationId: body.session.activeOrganizationId ?? null,
  };
};

/** The signed-in person and their active organization, or null. */
export const loadSession = createServerFn({ method: "GET" }).handler(
  async (): Promise<Session | null> => {
    const { authSession } = await import("../../server/api.server");
    return toSession(await authSession<BetterAuthSession>());
  },
);

/**
 * Everything the root route reads for a document, in one API call: the
 * session, the person's organizations, and the checkout an Owner must start a
 * plan at first when `redirect` (the page being opened) is given.
 */
export const loadDocument = createServerFn({ method: "GET" })
  .validator((redirect: string | null) => redirect)
  .handler(
    async ({
      data: redirect,
    }): Promise<{
      session: Session | null;
      organizations: UserOrganization[];
      checkout: string | null;
    }> => {
      const { apiDocument } = await import("../../server/api.server");
      const body = await apiDocument<{
        session: BetterAuthSession;
        organizations: UserOrganization[];
        checkout: string | null;
      }>(
        redirect === null
          ? "/v1/me/document"
          : `/v1/me/document?redirect=${encodeURIComponent(redirect)}`,
      );
      return {
        session: toSession(body.session),
        organizations: body.organizations,
        checkout: body.checkout,
      };
    },
  );

/** Whether a person still has to enter their first and last name. */
export const needsName = (user: SessionUser) =>
  !user.firstName?.trim() || !user.lastName?.trim();

/**
 * How people get in here: whether anyone may create an account (or only
 * invitees), whether Google sign-in is configured, and the bot check's
 * site key where sign-in links need one.
 */
export const loadAuthOptions = createServerFn({ method: "GET" }).handler(
  async () => {
    const { signUpIsOpen, googleSignIn, turnstileSiteKey } =
      await import("../../server/run-mode.server");
    return {
      signUpOpen: signUpIsOpen(),
      google: googleSignIn(),
      turnstile: turnstileSiteKey(),
    };
  },
);

export type InvitationPreview = {
  email: string;
  organizationName: string;
  inviterName: string;
  status: "pending" | "accepted" | "rejected" | "canceled" | "expired";
  expiresAt: string;
};

/** What a signed-out invitee may see of their invitation, or null. */
export const loadInvitationPreview = createServerFn({ method: "GET" })
  .validator((id: string) => id)
  .handler(async ({ data: id }): Promise<InvitationPreview | null> => {
    const { apiRequest } = await import("../../server/api.server");
    const response = await apiRequest(
      `/api/invitations/${encodeURIComponent(id)}`,
    );
    if (!response.ok) {
      await response.body?.cancel();
      return null;
    }
    return response.json<InvitationPreview>();
  });

/** Makes an organization the session's active one. */
export const activateOrganization = createServerFn({ method: "POST" })
  .validator((input: { organizationId: string }) => input)
  .handler(async ({ data }) => {
    const { apiJson } = await import("../../server/api.server");
    await apiJson("/api/auth/organization/set-active", {
      method: "POST",
      body: JSON.stringify({ organizationId: data.organizationId }),
    });
    return { organizationId: data.organizationId };
  });

/** The person's organizations, by name. */
export const loadOrganizations = createServerFn({ method: "GET" }).handler(
  async (): Promise<UserOrganization[]> => {
    const { apiJson } = await import("../../server/api.server");
    const organizations = await apiJson<{ id: string; name: string }[]>(
      "/api/auth/organization/list",
    );
    return organizations
      .map(({ id, name }) => ({ id, name }))
      .sort((left, right) => left.name.localeCompare(right.name));
  },
);

export type DeviceCode = {
  state: "pending" | "approved" | "denied" | "invalid" | "expired" | "used";
  userCode: string;
};

/**
 * Claims a `preprocess login` code for the signed-in person and says what
 * they can do with it. Once someone has claimed a code, nobody else can.
 */
export const loadDeviceCode = createServerFn({ method: "GET" })
  .validator((userCode: string) => userCode)
  .handler(async ({ data: userCode }): Promise<DeviceCode> => {
    const { apiRequest } = await import("../../server/api.server");
    const response = await apiRequest(
      `/api/auth/device?user_code=${encodeURIComponent(userCode)}`,
    );
    const body = await response.json<{
      status?: "pending" | "approved" | "denied";
      client_id?: string;
      error?: string;
    }>();
    if (!response.ok)
      return {
        state: body.error === "expired_token" ? "expired" : "invalid",
        userCode,
      };
    // Only the person who claimed the code sees its client.
    if (!body.client_id || !body.status) return { state: "used", userCode };
    return { state: body.status, userCode };
  });

export type Invitation = {
  id: string;
  email: string;
  role: "owner" | "admin" | "member";
  organizationName: string;
  inviterEmail: string;
  status: "pending" | "accepted" | "rejected" | "canceled";
  expiresAt: string;
};

/** An invitation addressed to the signed-in person, or why it can't be read. */
export const loadInvitation = createServerFn({ method: "GET" })
  .validator((id: string) => id)
  .handler(
    async ({
      data: id,
    }): Promise<
      | { invitation: Invitation; problem: null }
      | { invitation: null; problem: string }
    > => {
      const { apiRequest } = await import("../../server/api.server");
      const response = await apiRequest(
        `/api/auth/organization/get-invitation?id=${encodeURIComponent(id)}`,
      );
      const body = await response.json<Invitation & { message?: string }>();
      if (!response.ok)
        return {
          invitation: null,
          problem: body.message ?? "This invitation can't be opened.",
        };
      return { invitation: body, problem: null };
    },
  );
