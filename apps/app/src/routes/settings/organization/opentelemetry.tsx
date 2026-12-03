import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/settings/organization/opentelemetry")({
  beforeLoad: () => {
    throw redirect({ to: "/settings/organization/observability" });
  },
});
