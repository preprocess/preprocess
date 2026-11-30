import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/settings/organization/opentelemetry")({
  beforeLoad: ({ search }) => {
    throw redirect({
      to: "/settings/organization/observability",
      search: { ...search, tab: "export" },
    });
  },
});
