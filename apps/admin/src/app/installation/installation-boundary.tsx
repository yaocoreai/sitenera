import { lazy, Suspense, useEffect } from "react";

import { usePathname, useRouter, useSearchParams } from "@admin/common/navigation";
import { useAuth } from "@admin/features/admin/login/public";
import { useInstallStatus } from "@admin/features/install/public";
import { resolveInstallationRouteState } from "./route";
import { InstallStatusChecking, InstallStatusError } from "./status-screen";

const AdminChrome = lazy(() =>
  import("./admin-chrome").then((mod) => ({ default: mod.AdminChrome })),
);

export function InstallationBoundary({ children }: { children: React.ReactNode }) {
  const pathname = usePathname() ?? "/";
  const search = useSearchParams().toString();
  const router = useRouter();
  const auth = useAuth();
  const installStatus = useInstallStatus();
  const status = installStatus.data;
  const state = resolveInstallationRouteState({
    installed: status?.installed,
    skipLogin: status?.skipLogin === true,
    entered: auth.isAuthenticated,
    authReady: auth.isReady,
    failed: installStatus.isError && status === undefined,
    pathname,
    search,
  });
  const redirectTarget = state.type === "redirect" ? state.target : null;

  useEffect(() => {
    const currentPath = pathname.replace(/\/+$/, "") || "/";
    if (!redirectTarget || redirectTarget === currentPath) return;
    router.replace(redirectTarget);
  }, [pathname, redirectTarget, router]);

  if (state.type === "error") {
    return <InstallStatusError onRetry={() => void installStatus.refetch()} />;
  }

  if (state.type !== "content") {
    return <InstallStatusChecking />;
  }

  return (
    <Suspense fallback={<InstallStatusChecking />}>
      <AdminChrome>{children}</AdminChrome>
    </Suspense>
  );
}
