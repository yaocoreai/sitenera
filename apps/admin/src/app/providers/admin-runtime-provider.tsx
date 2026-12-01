import { useEffect, type ReactNode } from "react";

import { configureHttpLifecycle } from "@admin/api/http/lifecycle";
import { AuthRuntimeProvider } from "@admin/common/auth";
import { useAuthStore } from "@admin/common/auth/auth-store";
import { applyAdminSession, clearAdminSession, getSession, useAuth } from "@admin/features/admin/login/public";
import { reloadInstallStatus } from "@admin/features/install/public";

export function AdminRuntimeProvider({ children }: { children: ReactNode }) {
  const authRuntime = useAuth();
  const bootstrapSession = authRuntime.bootstrapSession;
  useEffect(() => {
    let disposed = false;
    let recovering = false;
    const disconnect = configureHttpLifecycle({
      onUnauthorized: () => {
        if (recovering || disposed || useAuthStore.getState().bootstrapStatus === "loading") return;
        clearAdminSession();
        recovering = true;
        useAuthStore.getState().beginBootstrap();
        void (async () => {
          try {
            const status = await reloadInstallStatus();
            if (disposed) return;
            if (status.user && status.session) {
              applyAdminSession({ user: status.user, session: status.session });
              return;
            }
            if (!status.skipLogin || !status.installed) {
              clearAdminSession();
              return;
            }
            const session = await getSession();
            if (!disposed) applyAdminSession(session);
          } catch {
            if (!disposed) clearAdminSession();
          } finally {
            recovering = false;
          }
        })();
      },
    });
    return () => {
      disposed = true;
      disconnect();
    };
  }, []);
  useEffect(() => {
    const restoreSession = (reload: boolean) => {
      const state = useAuthStore.getState();
      if (state.status !== "authenticated" && state.bootstrapStatus !== "loading") {
        void bootstrapSession(reload ? { reload: true } : undefined);
      }
    };
    restoreSession(false);
    const refreshSession = () => restoreSession(true);
    window.addEventListener("focus", refreshSession);
    return () => window.removeEventListener("focus", refreshSession);
  }, [bootstrapSession]);
  return <AuthRuntimeProvider value={authRuntime}>{children}</AuthRuntimeProvider>;
}
