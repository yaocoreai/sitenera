import { authConfig } from './paths';

const blockedRedirectPrefixes = authConfig.blockedRedirectPrefixes;

export const DEFAULT_AUTH_REDIRECT = authConfig.defaultAuthenticatedPath;

export type AuthBoundaryRenderState = 'loading' | 'hidden' | 'content';

export function resolveAuthBoundaryRenderState(input: {
  isAuthenticated: boolean;
  isBootstrapping: boolean;
  isReady: boolean;
  mode: 'required' | 'guest-only';
}): AuthBoundaryRenderState {
  if (!input.isReady || input.isBootstrapping) {
    return 'loading';
  }

  if (input.mode === 'required') {
    return input.isAuthenticated ? 'content' : 'hidden';
  }

  return input.isAuthenticated ? 'hidden' : 'content';
}

function normalizeGuardPath(pathname: string) {
  if (!pathname || pathname === '/') {
    return '/';
  }

  return pathname.replace(/\/+$/, '');
}

function matchesRoutePrefix(pathname: string, prefixes: readonly string[]) {
  const normalizedPath = normalizeGuardPath(pathname);

  return prefixes.some(
    (prefix) =>
      normalizedPath === prefix || normalizedPath.startsWith(`${prefix}/`),
  );
}

export function resolveSafeRedirectTarget(
  redirect: string | null | undefined,
  fallback = DEFAULT_AUTH_REDIRECT,
) {
  if (!redirect || !redirect.startsWith('/') || redirect.startsWith('//')) {
    return fallback;
  }

  if (matchesRoutePrefix(redirect, blockedRedirectPrefixes)) {
    return fallback;
  }

  return redirect;
}
