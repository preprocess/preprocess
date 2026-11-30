import { createFileRoute, redirect } from "@tanstack/react-router";

// An unknown settings path opens Profile rather than a bare Not Found.
export const Route = createFileRoute("/settings/$")({
  beforeLoad: () => {
    throw redirect({ to: "/settings/account", replace: true });
  },
});
