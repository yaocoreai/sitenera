import { canonicalPolicyPublishes } from "../../contract/canonical-policy.ts";
import { siteLocaleRouting, type SiteLocaleRouting } from "../../contract/locale-routing.ts";
import { t, msg } from "@admin/common/i18n";
import type { CmsSite } from "@admin/api/modules/cms-site";
import { listedLanguageCode } from "@admin/common/utils/languages";

export const SITE_MENU_NODE_KEY = 'site-management';
export const SITE_UPDATE_ACTION = 'site.management.update';

export type SiteRow = CmsSite;

export type { SiteLocaleRouting };

export type SiteFormValues = {
  remark: string;
  defaultLocale: string;
  supportedLocales: string[];
  localeRouting: SiteLocaleRouting;
  defaultCurrency: string;
  status: 'active' | 'inactive';
};

export function toErrorMessage(error: unknown, fallback: string) {
  return error instanceof Error ? t(error.message) : t(fallback);
}

export function primarySiteHost(site: Pick<SiteRow, "domains">) {
  return (
    site.domains.find((domain) => canonicalPolicyPublishes(domain.canonicalPolicy))?.host
    ?? site.domains[0]?.host
  );
}

export function parseSupportedLocales(value: string) {
  return Array.from(
    new Set(
      value
        .split(/[\s,]+/)
        .map(normalizeLocale)
        .filter((locale): locale is string => Boolean(locale))
        .filter(Boolean),
    ),
  );
}

export function normalizeLocale(value: string): string | undefined {
  const listed = listedLanguageCode(value);
  if (listed) return listed;
  try { return new Intl.Locale(value.trim()).toString().toLowerCase(); } catch { return undefined; }
}

export function siteLocaleKey(value: string): string {
  return normalizeLocale(value) ?? value.trim().toLowerCase();
}

export function siteLocaleIssue(
  values: SiteFormValues,
  domains: readonly Readonly<{ defaultLocale?: string | null }>[],
): string | undefined {
  const supported = new Set(values.supportedLocales.map(siteLocaleKey).filter(Boolean));
  const defaultLocale = siteLocaleKey(values.defaultLocale);
  if (!defaultLocale || !supported.has(defaultLocale)) return msg('Supported locales must include the source locale');
  if (domains.some((domain) => {
    const locale = domain.defaultLocale ? siteLocaleKey(domain.defaultLocale) : '';
    return Boolean(locale) && !supported.has(locale);
  })) return msg('Domain locale must be supported by the site');
  return undefined;
}

export function normalizeSiteFormValues(values: SiteFormValues): SiteFormValues {
  const supportedLocales = Array.from(new Set(
    values.supportedLocales
      .map((locale) => normalizeLocale(locale) ?? locale.trim().toLowerCase())
      .filter(Boolean),
  ));
  const defaultLocale = normalizeLocale(values.defaultLocale) ?? values.defaultLocale.trim().toLowerCase();
  return {
    ...values,
    remark: values.remark.trim(),
    defaultLocale,
    supportedLocales,
    localeRouting: values.localeRouting,
    defaultCurrency: values.defaultCurrency.trim().toLowerCase(),
  };
}

export function buildSiteFormValues(site: SiteRow): SiteFormValues {
  return normalizeSiteFormValues({
    remark: site.remark ?? '',
    defaultLocale: site.defaultLocale,
    supportedLocales: [...site.supportedLocales],
    localeRouting: siteLocaleRouting(site.localeRouting) ?? 'path',
    defaultCurrency: site.defaultCurrency,
    status: site.status === 'inactive' ? 'inactive' : 'active',
  });
}
