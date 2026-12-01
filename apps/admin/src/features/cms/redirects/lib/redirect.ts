import { cmsRedirectStatusCodeName, cmsRedirectStatusCodeValue, type CmsRedirectStatusCodeName } from "../../contract/redirect-status.ts";
import { t, msg } from "@admin/common/i18n";
import type { CmsRedirect, CmsRedirectCreate } from '@admin/api/modules/cms-redirect';
import type { CmsSite } from '@admin/api/modules/cms-site';
export const REDIRECT_MENU_NODE_KEY = 'redirects';
export const REDIRECT_CREATE_ACTION = 'site.redirects.create';
export const REDIRECT_UPDATE_ACTION = 'site.redirects.update';
export const REDIRECT_DELETE_ACTION = 'site.redirects.delete';
export const REDIRECT_ALL_SCOPE_VALUE = '__all__';
export const REDIRECT_FROM_PATH_MAX_LENGTH = 686;
export const REDIRECT_TO_PATH_MAX_LENGTH = 2048;

export type RedirectRow = CmsRedirect;
export type RedirectSiteRow = CmsSite;

export type RedirectFormValues = {
  host: string;
  fromPath: string;
  toPath: string;
  statusCode: CmsRedirectStatusCodeName;
  remark: string;
};

const redirectPathPattern = /^\/(?:[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*(?:\/[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*)*(?:\.[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*)?)?$/;

export function normalizeRedirectPath(value: string) {
  const trimmed = value.trim();
  if (!trimmed) return '';
  const withSlash = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  const collapsed = withSlash.replace(/\/{2,}/g, '/');
  return collapsed === '/' ? collapsed : collapsed.replace(/\/+$/, '');
}

export function isRedirectPath(value: string) {
  return redirectPathPattern.test(normalizeRedirectPath(value));
}

export function redirectPathError(
  value: string,
  max: number,
  lengthMessage: string,
  retained?: string,
) {
  const trimmed = value.trim();
  if (trimmed && !trimmed.startsWith('/')) return msg('Path must start with /');
  const normalized = normalizeRedirectPath(value);
  if (normalized.length > max) return lengthMessage;
  if (retained && normalized === normalizeRedirectPath(retained)) return undefined;
  if (!isRedirectPath(value)) return msg('Use English letters, numbers, and hyphens in each path segment');
  return undefined;
}

export function createEmptyRedirectFormValues(): RedirectFormValues {
  return {
    host: REDIRECT_ALL_SCOPE_VALUE,
    fromPath: '',
    toPath: '',
    statusCode: '302',
    remark: '',
  };
}

export function buildRedirectFormValues(redirect: RedirectRow): RedirectFormValues {
  return {
    host: redirect.host ?? REDIRECT_ALL_SCOPE_VALUE,
    fromPath: redirect.fromPath,
    toPath: redirect.toPath,
    statusCode: cmsRedirectStatusCodeName(redirect.statusCode),
    remark: redirect.remark ?? '',
  };
}

export function buildRedirectMutationPayload(
  values: RedirectFormValues,
): Omit<CmsRedirectCreate, 'siteId'> {
  return {
    host: values.host === REDIRECT_ALL_SCOPE_VALUE ? '' : values.host,
    fromPath: normalizeRedirectPath(values.fromPath),
    toPath: normalizeRedirectPath(values.toPath),
    statusCode: cmsRedirectStatusCodeValue(values.statusCode),
    ...(values.remark.trim() ? { remark: values.remark.trim() } : { remark: '' }),
  };
}

export function toErrorMessage(error: unknown, fallback: string) {
  return error instanceof Error ? t(error.message) : t(fallback);
}
