import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/settings/organization/audit-logs")({
  beforeLoad: ({ search }) => {
    throw redirect({
      to: "/settings/organization/audit",
      search: { ...search, tab: "log" },
    });
  },
});
