// The sidebar notice stack's billing items (PRE-128 adds auto-reload's
// failed and cap-reached states), in the order and wording of the Billing
// handoff.

import { describe, expect, it } from "vitest";

import {
  buildNotices,
  removedGroupNoticeId,
  type Billing,
} from "../src/features/notices/notices";
import type { AuditVerification } from "../src/features/settings/audit-verification";
import { seededLicense } from "../src/features/settings/license-seed";

const RELOAD = {
  enabled: true,
  belowCredits: 2_500,
  addCredits: 10_000,
  monthlyLimitUsd: 500,
  failed: null,
  capReachedUntil: null,
};

const billing = (overrides: Partial<Billing> = {}): Billing => ({
  plan: "team",
  started: true,
  change: null,
  credits: { remaining: 10_037, owed: 0 },
  pastDue: false,
  autoReload: RELOAD,
  ...overrides,
});

const notices = (b: Billing, administers = true) =>
  buildNotices({
    billing: b,
    administers,
    dismissed: new Set(),
    announcements: false,
  });

const DECLINED = {
  at: "2026-11-26T09:12:00.000Z",
  reason: "card_declined" as const,
};

describe("auto-reload notices", () => {
  it("warns Owners and Admins that a declined reload failed, linking to Billing", () => {
    expect(
      notices(billing({ autoReload: { ...RELOAD, failed: DECLINED } })),
    ).toEqual([
      {
        id: "reload-failed",
        level: "warning",
        title: "Auto-reload failed",
        detail: "Card declined",
        href: "/settings/organization/billing",
        action: "Update card",
      },
    ]);
  });

  it("doesn't say the card was declined when the processor gave no reason", () => {
    const [notice] = notices(
      billing({
        autoReload: { ...RELOAD, failed: { ...DECLINED, reason: null } },
      }),
    );
    expect(notice).toEqual({
      id: "reload-failed",
      level: "warning",
      title: "Auto-reload failed",
      href: "/settings/organization/billing",
      action: "Update card",
    });
  });

  it("says when a capped auto-reload resumes", () => {
    expect(
      notices(
        billing({
          autoReload: {
            ...RELOAD,
            capReachedUntil: "2026-12-01T00:00:00.000Z",
          },
        }),
      ),
    ).toEqual([
      {
        id: "reload-cap",
        level: "warning",
        title: "Auto-reload cap reached",
        detail: "Resumes Dec 1",
        href: "/settings/organization/billing",
        action: "Edit cap",
      },
    ]);
  });

  it("orders them among the other warnings, after the empty balance error", () => {
    const ids = notices(
      billing({
        credits: { remaining: 412, owed: 0 },
        pastDue: true,
        change: { plan: "free", at: "2026-12-01T00:00:00.000Z" },
        autoReload: {
          ...RELOAD,
          failed: DECLINED,
          capReachedUntil: "2026-12-01T00:00:00.000Z",
        },
      }),
    ).map((n) => n.id);
    expect(ids).toEqual([
      "past-due",
      "reload-failed",
      "low-balance",
      "reload-cap",
      "team-ending",
    ]);
    expect(
      notices(
        billing({
          credits: { remaining: 0, owed: 0 },
          autoReload: { ...RELOAD, failed: DECLINED },
        }),
      ).map((n) => n.id),
    ).toEqual(["credit-stop", "reload-failed"]);
  });

  it("shows Members neither", () => {
    expect(
      notices(
        billing({
          autoReload: {
            ...RELOAD,
            failed: DECLINED,
            capReachedUntil: "2026-12-01T00:00:00.000Z",
          },
        }),
        false,
      ),
    ).toEqual([]);
  });
});

describe("billing notices by role", () => {
  const empty = billing({ credits: { remaining: 0, owed: 0 } });

  it("leads the Owner to Billing to add credits", () => {
    expect(notices(empty)).toEqual([
      {
        id: "credit-stop",
        level: "error",
        title: "Credit balance is empty",
        detail: "Cases paused",
        href: "/settings/organization/billing",
        action: "Add credits",
      },
    ]);
  });

  it("asks an Admin, who can't open Billing, to ask an Owner", () => {
    const admin = buildNotices({
      billing: billing({
        credits: { remaining: 0, owed: 0 },
        pastDue: true,
        change: { plan: "free", at: "2026-12-01T00:00:00.000Z" },
      }),
      administers: true,
      owns: false,
      dismissed: new Set(),
      announcements: false,
    });
    expect(admin.map((n) => n.id)).toEqual([
      "credit-stop",
      "past-due",
      "team-ending",
    ]);
    for (const notice of admin) {
      expect(notice.href).toBeUndefined();
      expect(notice.action).toBe("Ask an Owner");
    }
    expect(admin[0]?.detail).toBe("Cases paused");
  });

  it("tells a Member cases are paused without a link", () => {
    expect(notices(empty, false)).toEqual([
      {
        id: "credit-stop",
        level: "error",
        title: "Cases are paused",
        detail: "Credits ran out",
        action: "Ask an Owner",
      },
    ]);
  });
});

describe("license notices", () => {
  const withLicense = (
    state: "active" | "grace" | "expired" | "invalid" | "none",
    administers = true,
    owns = administers,
  ) =>
    buildNotices({
      billing: null,
      license: seededLicense(state),
      administers,
      owns,
      dismissed: new Set(),
      announcements: false,
    });

  it("warns Owners and Admins in grace with the grace end, linking to License", () => {
    expect(withLicense("grace")).toEqual([
      {
        id: "license-grace",
        level: "warning",
        title: "License expired",
        detail: "Grace ends Dec 15",
        href: "/settings/organization/license",
        action: "Renew",
      },
    ]);
  });

  it("asks an Admin, for whom License is read-only, to ask an Owner", () => {
    expect(withLicense("grace", true, false)).toEqual([
      {
        id: "license-grace",
        level: "warning",
        title: "License expired",
        detail: "Grace ends Dec 15",
        action: "Ask an Owner",
      },
    ]);
  });

  it("says paid features are off past grace and for an invalid key", () => {
    expect(withLicense("expired")).toMatchObject([
      {
        id: "license-expired",
        level: "error",
        detail: "Features off",
        action: "Renew",
      },
    ]);
    expect(withLicense("invalid")).toMatchObject([
      { id: "license-invalid", level: "warning", action: "Check key" },
    ]);
  });

  it("shows nothing for an active key, no key, or to Members", () => {
    expect(withLicense("active")).toEqual([]);
    expect(withLicense("none")).toEqual([]);
    expect(withLicense("grace", false)).toEqual([]);
    expect(withLicense("expired", false)).toEqual([]);
  });
});

describe("removed group notices", () => {
  const contractors = {
    id: "grp_01m8_contractors",
    slug: "contractors",
    name: "Contractors",
    removedAt: "2026-11-27T15:10:00.000Z",
    agents: 2,
  };
  const withGroups = (
    removedGroups: (typeof contractors)[],
    dismissed: string[] = [],
  ) =>
    buildNotices({
      billing: null,
      administers: false,
      dismissed: new Set(dismissed),
      announcements: false,
      removedGroups,
    });

  it("warns that the identity provider removed a group, linking to the group", () => {
    expect(withGroups([contractors])).toEqual([
      {
        id: "group-removed-grp-01m8-contractors",
        level: "warning",
        title: "Contractors was removed",
        detail: "2 agents name it",
        href: "/settings/organization/groups/grp_01m8_contractors",
        action: "Review",
        date: contractors.removedAt,
        dismissible: true,
      },
    ]);
    expect(withGroups([{ ...contractors, agents: 1 }])[0]?.detail).toBe(
      "1 agent names it",
    );
  });

  it("uses a dismissal id the API accepts and hides a dismissed group", () => {
    const id = removedGroupNoticeId("grp_" + "X".repeat(80));
    expect(id).toMatch(/^[a-z0-9][a-z0-9-]{0,63}$/);
    expect(
      withGroups([contractors], [removedGroupNoticeId(contractors.id)]),
    ).toEqual([]);
  });
});

describe("audit chain notice", () => {
  const broken: AuditVerification = {
    ok: false,
    checkedThroughSeq: 411,
    checkedThroughDay: "2026-11-27",
    firstBreak: { seq: 412, day: "2026-11-28" },
    verifiedAt: "2026-12-02T00:05:00.000Z",
  };
  const audit = (auditVerification: AuditVerification, owns: boolean) =>
    buildNotices({
      billing: null,
      administers: true,
      owns,
      dismissed: new Set(),
      announcements: false,
      auditVerification,
    });

  it("tells Owners the chain broke, naming the event and day", () => {
    expect(audit(broken, true)).toEqual([
      {
        id: "audit-chain-broken",
        level: "error",
        title: "Audit chain broke",
        detail: "Event #412 on Nov 28 doesn't match its signed manifest.",
        href: "/settings/organization/audit",
        action: "Open audit log",
      },
    ]);
  });

  it("shows nothing to Admins", () => {
    expect(audit(broken, false)).toEqual([]);
  });

  it("clears once a later check passes, and before the first one", () => {
    expect(
      audit(
        {
          ok: true,
          checkedThroughSeq: 500,
          checkedThroughDay: "2026-12-02",
          verifiedAt: "2026-12-03T00:05:00.000Z",
        },
        true,
      ),
    ).toEqual([]);
    expect(audit(null, true)).toEqual([]);
  });

  it("comes before warnings", () => {
    expect(
      buildNotices({
        billing: billing({ pastDue: true }),
        administers: true,
        owns: true,
        dismissed: new Set(),
        announcements: false,
        auditVerification: broken,
      }).map(({ id }) => id),
    ).toEqual(["audit-chain-broken", "past-due"]);
  });
});
