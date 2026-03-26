import { createFileRoute } from "@tanstack/react-router";

import { UsageDashboardPage } from "@/components/usage-dashboard-page";

export const Route = createFileRoute("/dashboard/")({
  component: UsageDashboardPage,
});
