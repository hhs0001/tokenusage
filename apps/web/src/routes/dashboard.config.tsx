import { createFileRoute } from "@tanstack/react-router";

import { DashboardConfigPage } from "@/components/dashboard-config-page";

export const Route = createFileRoute("/dashboard/config")({
  component: DashboardConfigPage,
});
