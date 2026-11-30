import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";

import { useBilling } from "../../../features/billing/billing-api";
import { billingShown } from "../../../features/billing/billing-types";
import { useSettingsRole } from "../../../features/settings/use-role";

// Guardrails merged into Policies (PRE-186). Its sections were hashes, which
// never reach the server, so a server render redirects from the browser once
// it can read the hash. #spending goes to its one editor, Billing, for an
// Owner who has Billing.
const SECTION: Record<string, "guardrails" | "network" | "sandboxes"> = {
  requests: "guardrails",
  network: "network",
  sandbox: "sandboxes",
};

export const Route = createFileRoute("/settings/organization/guardrails")({
  validateSearch: (search: Record<string, unknown>): { request?: string } =>
    typeof search.request === "string" ? { request: search.request } : {},
  beforeLoad: ({ location, search }) => {
    if (typeof window === "undefined") return;
    const hash = location.hash;
    if (hash === "spending") return;
    if (hash === "models")
      throw redirect({ to: "/settings/organization/models", replace: true });
    throw redirect({
      to: "/settings/organization/policies",
      search,
      hash: SECTION[hash] ?? "guardrails",
      replace: true,
    });
  },
  component: GuardrailsRedirect,
});

function GuardrailsRedirect() {
  const navigate = useNavigate();
  const search = Route.useSearch();
  const role = useSettingsRole();
  const billing = useBilling();
  const hasBilling = billing.data ? billingShown(billing.data) : billing.data;
  const [hash] = useState(() =>
    typeof window === "undefined" ? "" : window.location.hash.slice(1),
  );
  const done = useRef(false);
  useEffect(() => {
    if (done.current) return;
    if (hash === "models") {
      done.current = true;
      void navigate({ to: "/settings/organization/models", replace: true });
      return;
    }
    if (hash === "spending") {
      if (role === undefined) return;
      if (role === "owner") {
        if (hasBilling === undefined) return;
        if (hasBilling) {
          done.current = true;
          void navigate({
            to: "/settings/organization/billing",
            hash: "spending",
            replace: true,
          });
          return;
        }
      }
    }
    done.current = true;
    void navigate({
      to: "/settings/organization/policies",
      search,
      hash: SECTION[hash] ?? "guardrails",
      replace: true,
    });
  }, [navigate, search, hash, role, hasBilling]);
  return null;
}
