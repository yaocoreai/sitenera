import { ADMIN_DEFAULT_HOME_PATH, ADMIN_INSTALL_PATH, ADMIN_LOGIN_PATH } from '@admin/config/auth';

export type InstallationRouteState =
  | { type: 'loading' }
  | { type: 'error' }
  | { type: 'redirect'; target: string }
  | { type: 'content' };

export function resolveInstallationRouteState(input: {
  installed: boolean | undefined;
  skipLogin: boolean;
  entered: boolean;
  authReady: boolean;
  failed: boolean;
  pathname: string;
  search?: string;
}): InstallationRouteState {
  if (input.failed) return { type: 'error' };
  if (input.installed === undefined) return { type: 'loading' };
  const pathname = input.pathname.replace(/\/+$/, '') || '/';

  if (!input.installed && pathname !== ADMIN_INSTALL_PATH) {
    return { type: 'redirect', target: ADMIN_INSTALL_PATH };
  }

  if (
    input.installed &&
    input.skipLogin &&
    !input.entered &&
    !input.authReady
  ) {
    return { type: 'loading' };
  }

  if (input.installed && pathname === ADMIN_INSTALL_PATH) {
    return {
      type: 'redirect',
      target: input.skipLogin && input.entered ? ADMIN_DEFAULT_HOME_PATH : ADMIN_LOGIN_PATH,
    };
  }

  if (input.installed && input.skipLogin && input.entered && pathname === ADMIN_LOGIN_PATH) {
    return { type: 'redirect', target: ADMIN_DEFAULT_HOME_PATH };
  }

  if (input.installed && pathname !== ADMIN_LOGIN_PATH) {
    if (!input.authReady) return { type: 'loading' };
    if (!input.entered) {
      return { type: 'redirect', target: loginTarget(pathname, input.search ?? '') };
    }
  }

  return { type: 'content' };
}

function loginTarget(pathname: string, search: string) {
  const current = search ? `${pathname}?${search}` : pathname;
  const params = new URLSearchParams({ redirect: current });
  return `${ADMIN_LOGIN_PATH}?${params.toString()}`;
}
