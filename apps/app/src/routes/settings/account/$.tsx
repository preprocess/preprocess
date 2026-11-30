import { createFileRoute, redirect } from "@tanstack/react-router";

// An unknown account settings path opens Profile.
export const Route = createFileRoute("/settings/account/$")({
  beforeLoad: () => {
    throw redirect({ to: "/settings/account", replace: true });
  },
});
