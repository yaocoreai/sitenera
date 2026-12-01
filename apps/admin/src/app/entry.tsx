import { lazy, Suspense, useEffect, useState } from "react";

import { useInstallStatus } from "@admin/features/install/public";

import { InstallStatusChecking, InstallStatusError } from "./installation/status-screen";

const RouterRoot = lazy(() => import("./router-root"));

export function AdminEntry() {
  const status = useInstallStatus();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (status.data) setOpen(true);
  }, [status.data]);
  if (open) {
    return (
      <Suspense fallback={<InstallStatusChecking />}>
        <RouterRoot />
      </Suspense>
    );
  }
  if (status.isError) return <InstallStatusError onRetry={() => status.refetch()} />;
  return <InstallStatusChecking />;
}
