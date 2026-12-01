import { Suspense, useEffect, useMemo } from 'react';
import { usePathname, useRouter, useSearchParams } from '@admin/common/navigation';

import { ADMIN_LOGIN_PATH } from './paths';
import { useAuthRuntime } from '@admin/common/auth/context';
import { t } from '@admin/common/i18n';
import {
  DEFAULT_AUTH_REDIRECT,
  resolveAuthBoundaryRenderState,
  resolveSafeRedirectTarget,
} from '@admin/common/auth/route';

type AuthBoundaryProps = {
  mode: 'required' | 'guest-only';
  children: React.ReactNode;
};

function AuthBoundaryInner({ mode, children }: AuthBoundaryProps) {
  const pathname = usePathname() ?? '/';
  const searchParams = useSearchParams();
  const router = useRouter();
  const {
    status,
    isAuthenticated,
    isReady,
    isBootstrapping,
    bootstrapSession,
  } = useAuthRuntime();

  const redirectTarget = useMemo(
    () =>
      resolveSafeRedirectTarget(
        searchParams.get('redirect'),
        DEFAULT_AUTH_REDIRECT,
      ),
    [searchParams],
  );
  const currentProtectedRedirectTarget = useMemo(() => {
    const currentPath = pathname || DEFAULT_AUTH_REDIRECT;
    const currentSearch = searchParams.toString();

    if (!currentSearch) {
      return currentPath;
    }

    return `${currentPath}?${currentSearch}`;
  }, [pathname, searchParams]);

  useEffect(() => {
    if (status !== 'unknown' || isBootstrapping) {
      return;
    }

    void bootstrapSession();
  }, [bootstrapSession, isBootstrapping, status]);

  useEffect(() => {
    if (!isReady) {
      return;
    }

    if (mode === 'required') {
      if (isAuthenticated) {
        return;
      }

      const params = new URLSearchParams({
        redirect: currentProtectedRedirectTarget,
      });
      router.replace(`${ADMIN_LOGIN_PATH}?${params.toString()}`);
      return;
    }

    if (mode === 'guest-only' && isAuthenticated) {
      router.replace(redirectTarget);
    }
  }, [
    isAuthenticated,
    isReady,
    mode,
    currentProtectedRedirectTarget,
    redirectTarget,
    router,
  ]);

  const renderState = resolveAuthBoundaryRenderState({
    isAuthenticated,
    isBootstrapping,
    isReady,
    mode,
  });

  if (renderState === 'loading') {
    return (
      <div className='flex min-h-screen items-center justify-center bg-background text-sm text-muted-foreground'>
        {t("Verifying administration access...")}</div>
    );
  }

  if (renderState === 'hidden') {
    return null;
  }

  return <>{children}</>;
}

export function AuthBoundary({ mode, children }: AuthBoundaryProps) {
  return (
    <Suspense
      fallback={
        <div className='flex min-h-screen items-center justify-center bg-background text-sm text-muted-foreground'>
          {t("Verifying administration access...")}</div>
      }
    >
      <AuthBoundaryInner mode={mode}>{children}</AuthBoundaryInner>
    </Suspense>
  );
}

export function AuthRequiredBoundary({ children }: Omit<AuthBoundaryProps, 'mode'>) {
  return <AuthBoundary mode='required'>{children}</AuthBoundary>;
}

export function GuestOnlyBoundary({ children }: Omit<AuthBoundaryProps, 'mode'>) {
  return <AuthBoundary mode='guest-only'>{children}</AuthBoundary>;
}
