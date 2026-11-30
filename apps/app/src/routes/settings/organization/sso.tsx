import { createFileRoute, redirect } from "@tanstack/react-router";

// Merged into Identity (PRE-186); the search params come along.
export const Route = createFileRoute("/settings/organization/sso")({
  beforeLoad: ({ location }) => {
    throw redirect({
      to: "/settings/organization/identity",
      search: { ...location.search, tab: "sso" },
    });
  },
});
