import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/settings/organization/network")({
  beforeLoad: ({ location }) => {
    throw redirect({
      to: "/settings/organization/policies",
      search: location.search,
      hash: "network",
    });
  },
});
