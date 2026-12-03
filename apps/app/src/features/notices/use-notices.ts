import { useQuery, useQueryClient } from "@tanstack/react-query";

import { currentScenario } from "../../scenarios/current-scenario";
import { useOrganizationId } from "../auth/auth-context";
import { ApiError, apiFetch, orgApi } from "../auth/client";
import { billingQuery } from "../billing/billing-api";
import { auditVerificationQuery } from "../settings/audit-verification";
import { seededRemovedGroups } from "../settings/directory-sync-api";
import type { RemovedGroup } from "../settings/directory-sync-seed";
import type { License } from "../settings/license-seed";
import { useAdministers, useOwns } from "../settings/use-role";
import { buildNotices, seededNotices } from "./notices";

const DISMISSED = ["notice-dismissals"];

type Dismissed = { ids: string[] };

/** The sidebar notice stack's notices, and dismissing an announcement. */
export function useNotices() {
  const organizationId = useOrganizationId();
  const queryClient = useQueryClient();
  const seeded = seededNotices(currentScenario().notices);
  const administers = useAdministers();
  const owner = useOwns();
  const billing = useQuery({
    ...billingQuery(organizationId),
    enabled: !seeded,
  });
  // Self-hosted only: our cloud answers 404. Members never ask.
  const license = useQuery({
    queryKey: ["license-notice", organizationId],
    meta: { notices: ["settings:license"] },
    enabled: !seeded && administers === true,
    retry: false,
    queryFn: async () => {
      try {
        return await orgApi<License>(organizationId, "/license");
      } catch (cause) {
        if (cause instanceof ApiError && cause.status === 404) return null;
        throw cause;
      }
    },
  });
  // Owners, Admins and Developers get the groups; everyone else an empty list.
  const syncState = currentScenario()["directory-sync"];
  const removedGroups = useQuery({
    queryKey: ["removed-groups", organizationId, syncState],
    meta: { notices: ["settings:groups", "settings:directory-sync"] },
    enabled: syncState !== "live" || !seeded,
    retry: false,
    queryFn: async () =>
      syncState !== "live"
        ? seededRemovedGroups(syncState)
        : (
            await orgApi<{ groups: RemovedGroup[] }>(
              organizationId,
              "/scim/removed-groups",
            )
          ).groups,
  });
  // Owners hear about a broken audit chain wherever they are.
  const audit = useQuery({
    ...auditVerificationQuery(organizationId),
    enabled: !seeded && owner === true,
    retry: false,
  });
  const dismissed = useQuery({
    queryKey: DISMISSED,
    queryFn: () => apiFetch<Dismissed>("/v1/me/notices/dismissed"),
  });

  // Billing notices wait for the person's role, and announcements for their
  // dismissals, so neither flashes the wrong item first.
  const live = {
    billing: billing.data ?? null,
    license: license.data ?? null,
    administers,
    owns: owner,
  };
  const {
    billing: source,
    license: installLicense,
    administers: manager,
    owns,
  } = seeded ?? live;
  const notices = buildNotices({
    billing: manager === undefined ? null : source,
    license: manager === true ? installLicense : null,
    administers: manager === true,
    owns: owns ?? manager === true,
    dismissed: new Set(dismissed.data?.ids),
    announcements: Boolean(dismissed.data) && (seeded?.announcements ?? true),
    removedGroups: removedGroups.data ?? [],
    auditVerification: seeded ? null : (audit.data ?? null),
  });

  const dismiss = (id: string) => {
    queryClient.setQueryData<Dismissed>(DISMISSED, (old) => ({
      ids: [...(old?.ids ?? []), id],
    }));
    void apiFetch(`/v1/me/notices/dismissed/${encodeURIComponent(id)}`, {
      method: "PUT",
    }).catch(() => queryClient.invalidateQueries({ queryKey: DISMISSED }));
  };

  return { notices, dismiss };
}
