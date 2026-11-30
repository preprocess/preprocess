// The People list's data, apart from the panel so the route's loader can
// start it on intent without waiting for the panel's code.

import { queryOptions } from "@tanstack/react-query";

import { apiFetch, orgApi } from "../auth/client";

export type Role = "owner" | "admin" | "member";

type Organization = {
  members: {
    id: string;
    userId: string;
    role: Role;
    createdAt: string;
    user: { name: string; email: string; image?: string | null };
  }[];
  invitations: {
    id: string;
    email: string;
    role: Role;
    status: "pending" | "accepted" | "rejected" | "canceled";
    expiresAt: string;
  }[];
};

type MemberGroups = { userId: string; groups: { name: string }[] }[];

export type Row =
  | {
      kind: "member";
      id: string;
      userId: string;
      name: string;
      email: string;
      image: string | null;
      role: Role;
      groups: string[];
      since: string;
    }
  | {
      kind: "invitation";
      id: string;
      email: string;
      role: Role;
      expired: boolean;
      expiresAt: string;
    };

/** The organization's members and pending invitations. */
export const membersQuery = (organizationId: string) =>
  queryOptions({
    queryKey: ["members", organizationId],
    meta: { notices: ["directory", "settings:members"] },
    queryFn: async (): Promise<Row[]> => {
      const [organization, groups] = await Promise.all([
        apiFetch<Organization>(
          `/api/auth/organization/get-full-organization?organizationId=${organizationId}`,
        ),
        orgApi<MemberGroups>(organizationId, "/members"),
      ]);
      const groupsOf = new Map(
        groups.map((member) => [
          member.userId,
          member.groups.map((group) => group.name),
        ]),
      );
      const members: Row[] = organization.members
        .map((member) => ({
          kind: "member" as const,
          id: member.id,
          userId: member.userId,
          name: member.user.name,
          email: member.user.email,
          image: member.user.image ?? null,
          role: member.role,
          groups: groupsOf.get(member.userId) ?? [],
          since: member.createdAt,
        }))
        .sort((left, right) => left.name.localeCompare(right.name));
      const invitations: Row[] = organization.invitations
        .filter((invitation) => invitation.status === "pending")
        .map((invitation) => ({
          kind: "invitation" as const,
          id: invitation.id,
          email: invitation.email,
          role: invitation.role,
          expired: new Date(invitation.expiresAt).getTime() < Date.now(),
          expiresAt: invitation.expiresAt,
        }));
      return [...members, ...invitations];
    },
  });
