import { useQuery } from "@tanstack/react-query";

import { useAuth, useOrganizationId } from "../auth/auth-context";
import { apiFetch, orgApi } from "../auth/client";

// The signed-in person's roles in the active organization; undefined until
// they have loaded.
function useMemberRoles() {
  const organizationId = useOrganizationId();
  const member = useQuery({
    queryKey: ["active-member", organizationId],
    meta: { notices: ["directory"] },
    queryFn: () =>
      apiFetch<{ role: string }>(
        `/api/auth/organization/get-active-member-role?organizationId=${encodeURIComponent(organizationId)}`,
      ),
  });
  return member.data?.role.split(",");
}

/**
 * Whether the signed-in person is an Owner or Admin of the active
 * organization; undefined until their role has loaded.
 */
export function useAdministers() {
  return useMemberRoles()?.some((r) => r === "owner" || r === "admin");
}

/** Whether the signed-in person is the active organization's Owner. */
export function useOwns() {
  return useMemberRoles()?.includes("owner") ?? false;
}

/** Whether the signed-in person is an Owner or Admin of the active organization. */
export function useCanAdminister() {
  return useAdministers() ?? false;
}

/**
 * Whether the signed-in person may deploy, promote and roll back: Owners,
 * Admins and the Developers group, as the API checks.
 */
export function useCanDeploy() {
  const canAdminister = useCanAdminister();
  const developer = useInDevelopersGroup(!canAdminister);
  return canAdminister || developer === true;
}

/**
 * How Settings sees the signed-in person: Owner, Admin, Developer (a Member
 * in the Developers group) or Operator (any other Member); undefined until
 * that is known.
 */
export type SettingsRole = "owner" | "admin" | "developer" | "operator";

export function useSettingsRole(): SettingsRole | undefined {
  const roles = useMemberRoles();
  const administers = roles?.some((r) => r === "owner" || r === "admin");
  const developer = useInDevelopersGroup(administers === false);
  if (!roles) return undefined;
  if (roles.includes("owner")) return "owner";
  if (administers) return "admin";
  if (developer === undefined) return undefined;
  return developer ? "developer" : "operator";
}

// Whether the signed-in person is in the Developers group; undefined until
// known, and while not enabled.
function useInDevelopersGroup(enabled: boolean) {
  const organizationId = useOrganizationId();
  const { user } = useAuth();
  const developer = useQuery({
    queryKey: ["developer", organizationId, user?.id],
    meta: { notices: ["directory"] },
    enabled: enabled && Boolean(user),
    queryFn: async () => {
      const [members, groups] = await Promise.all([
        orgApi<{ userId: string; groups: { id: string }[] }[]>(
          organizationId,
          "/members",
        ),
        orgApi<{ id: string; isDevelopers: boolean }[]>(
          organizationId,
          "/groups",
        ),
      ]);
      const mine = new Set(
        members.find((m) => m.userId === user?.id)?.groups.map((g) => g.id),
      );
      return groups.some((g) => g.isDevelopers && mine.has(g.id));
    },
  });
  return developer.data;
}
