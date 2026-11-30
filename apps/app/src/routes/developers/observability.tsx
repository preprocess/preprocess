import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/developers/observability")({
  beforeLoad: ({ search }) => {
    throw redirect({ to: "/settings/organization/observability", search });
  },
});
