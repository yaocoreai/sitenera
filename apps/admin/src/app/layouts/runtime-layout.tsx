import { Outlet } from "react-router";

import { InstallationBoundary } from "@admin/app/installation/installation-boundary";
import { AdminRuntimeProvider } from "@admin/app/providers/admin-runtime-provider";

export function RootRuntimeLayout() {
  return (
    <AdminRuntimeProvider>
      <InstallationBoundary>
        <Outlet />
      </InstallationBoundary>
    </AdminRuntimeProvider>
  );
}
