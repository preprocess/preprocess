import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/settings/organization/sandboxes")({
  beforeLoad: ({ location }) => {
    throw redirect({
      to: "/settings/organization/policies",
      search: location.search,
      hash: "sandboxes",
    });
  },
});
