import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";

// Guardrails merged into Policies (PRE-186). Its sections were hashes, which
// never reach the server, so a server render redirects from the browser once
// it can read the hash. #spending goes to the spending limit's one editor in
// Policies › Guardrails (PRE-222).
const SECTION: Record<
  string,
  "guardrails" | "network" | "sandboxes" | "spending-limit"
> = {
  requests: "guardrails",
  network: "network",
  sandbox: "sandboxes",
  spending: "spending-limit",
};

export const Route = createFileRoute("/settings/organization/guardrails")({
  validateSearch: (search: Record<string, unknown>): { request?: string } =>
    typeof search.request === "string" ? { request: search.request } : {},
  beforeLoad: ({ location, search }) => {
    if (typeof window === "undefined") return;
    const hash = location.hash;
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
  const [hash] = useState(() =>
    typeof window === "undefined" ? "" : window.location.hash.slice(1),
  );
  const done = useRef(false);
  useEffect(() => {
    if (done.current) return;
    done.current = true;
    if (hash === "models") {
      void navigate({ to: "/settings/organization/models", replace: true });
      return;
    }
    void navigate({
      to: "/settings/organization/policies",
      search,
      hash: SECTION[hash] ?? "guardrails",
      replace: true,
    });
  }, [navigate, search, hash]);
  return null;
}
