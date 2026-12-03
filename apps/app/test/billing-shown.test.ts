import { describe, expect, it } from "vitest";

import {
  type Billing,
  billingShown,
} from "../src/features/billing/billing-types";

// PRE-222: Billing & license shows to Owners on every plan, Free included and
// before a plan starts, so a Free Owner can add the card agents need. Admins
// and other roles never see Billing; they read the spending limit in Policies.
const billing = (plan: Billing["plan"], started: boolean): Billing => ({
  plan,
  started,
  required: false,
  seats: null,
  change: null,
  switched: null,
  credits: null,
  autoReload: null,
  card: null,
  email: null,
  pastDue: false,
  invoices: [],
  commit: null,
});

describe("billingShown", () => {
  it("shows Billing to an Owner on Free, before and after a card is on file", () => {
    expect(billingShown(true, billing("free", false))).toBe(true);
    expect(billingShown(true, billing("free", true))).toBe(true);
  });

  it("shows Billing to an Owner on a paid plan", () => {
    expect(billingShown(true, billing("team", true))).toBe(true);
    expect(billingShown(true, billing("enterprise", true))).toBe(true);
  });

  it("never shows Billing to Admins or other roles, on any plan", () => {
    for (const plan of ["free", "team", "enterprise"] as const)
      for (const started of [false, true]) {
        expect(billingShown(false, billing(plan, started))).toBe(false);
        expect(billingShown(undefined, billing(plan, started))).toBe(false);
      }
  });

  it("hides Billing where there is none: self-hosted, or billing off", () => {
    expect(billingShown(true, null)).toBe(false);
    expect(billingShown(true, undefined)).toBe(false);
  });
});
