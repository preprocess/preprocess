import { createFileRoute, redirect } from "@tanstack/react-router";

// An unknown organization settings path, such as /general, opens General.
export const Route = createFileRoute("/settings/organization/$")({
  beforeLoad: () => {
    throw redirect({ to: "/settings/organization", replace: true });
  },
});
