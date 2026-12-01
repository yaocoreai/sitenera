import { useCallback } from 'react';
import { useRouter } from '@admin/common/navigation';

import { createAdminSession, deleteAdminSession } from '@admin/api/admin-auth';
import { ADMIN_DEFAULT_HOME_PATH, ADMIN_LOGIN_PATH } from '@admin/common/auth/paths';
import { ensureInstallStatus, reloadInstallStatus } from '@admin/features/install/public';
import {
  applyAdminSession,
  clearAdminSession,
  getSession,
} from '../lib/session';
import { useAuthStore } from '@admin/common/auth/auth-store';
import type { AuthSession } from '../types';

let ongoingBootstrap: Promise<AuthSession | null> | null = null;

export function useAuth() {
  const router = useRouter();
  const authStore = useAuthStore();
  const beginBootstrap = authStore.beginBootstrap;

  const signIn = useCallback(async (payload: Parameters<typeof createAdminSession>[0]) => {
    const session = await createAdminSession(payload);
    return applyAdminSession(session);
  }, []);

  const signOut = useCallback(async () => {
    try {
      await deleteAdminSession();
    } finally {
      clearAdminSession();
      try {
        const status = await reloadInstallStatus();
        if (status.user && status.session) {
          applyAdminSession({ user: status.user, session: status.session });
          router.replace(ADMIN_DEFAULT_HOME_PATH);
          return;
        }
        if (status.skipLogin && status.installed) {
          try {
            applyAdminSession(await getSession());
            router.replace(ADMIN_DEFAULT_HOME_PATH);
            return;
          } catch {
            // The existing cookies did not restore a session.
          }
        }
      } catch {
        // The status request failed, so the console returns to the login page.
      }
      router.replace(ADMIN_LOGIN_PATH);
    }
  }, [router]);

  const bootstrapSession = useCallback((input?: { reload?: boolean }) => {
    if (ongoingBootstrap) return ongoingBootstrap;
    const loadStatus = input?.reload ? reloadInstallStatus : ensureInstallStatus;
    ongoingBootstrap = (async () => {
      beginBootstrap();
      try {
        const status = await loadStatus();
        if (status.user && status.session) {
          return applyAdminSession({ user: status.user, session: status.session });
        }
        if (!status.installed) {
          clearAdminSession();
          return null;
        }
        const session = await getSession();
        return applyAdminSession(session);
      } catch {
        clearAdminSession();
        return null;
      } finally {
        ongoingBootstrap = null;
      }
    })();
    return ongoingBootstrap;
  }, [beginBootstrap]);

  return {
    ...authStore,
    isAuthenticated: authStore.status === 'authenticated',
    isReady: authStore.bootstrapStatus === 'ready',
    isBootstrapping: authStore.bootstrapStatus === 'loading',
    signIn,
    signOut,
    bootstrapSession,
  };
}
