import { canonicalPolicyPublishes, canonicalPolicyRedirects, type CmsCanonicalPolicy } from "../../contract/canonical-policy.ts";
import { cmsRedirectStatusCodeName, cmsRedirectStatusCodeValue, type CmsRedirectStatusCodeName } from "../../contract/redirect-status.ts";
import { t, msg } from "@admin/common/i18n";
import type { CmsDomain, CmsDomainCreate } from "@admin/api/modules/cms-domain";
import type { CmsSite } from "@admin/api/modules/cms-site";
import type { FormFieldOption } from "@admin/common/form/types";
import { getEnumOptionLabel } from "@admin/features/internal/enum/public";

export const DOMAIN_MENU_NODE_KEY = "domain-management";
export const DOMAIN_CREATE_ACTION = "site.domains.create";
export const DOMAIN_UPDATE_ACTION = "site.domains.update";
export const DOMAIN_DELETE_ACTION = "site.domains.delete";
export const DOMAIN_DEFAULT_LOCALE_VALUE = "__site_default__";
export const DOMAIN_REDIRECT_MAX_LENGTH = 2048;

const domainHostPattern =
  /^(?=.{1,255}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const domainLocalePattern = /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/;

export type DomainRow = CmsDomain;
export type DomainSiteRow = CmsSite;

export type DomainFormValues = {
  host: string;
  defaultLocale: string;
  canonicalPolicy: CmsCanonicalPolicy;
  redirectTo: string;
  redirectStatusCode: CmsRedirectStatusCodeName;
  recoveryEnabled: boolean;
  indexNowFileId: string;
};

export function toErrorMessage(error: unknown, fallback: string) {
  return error instanceof Error ? t(error.message) : t(fallback);
}

export function independentDomainIds(
  domains: readonly Readonly<{
    id: string;
    canonicalPolicy: CmsCanonicalPolicy;
  }>[],
  excludedIds: Iterable<string> = [],
) {
  const latest = new Map<string, CmsCanonicalPolicy>();
  for (const domain of domains) latest.set(domain.id, domain.canonicalPolicy);
  const excluded = new Set(excludedIds);
  return new Set(
    [...latest]
      .filter(([id, policy]) => canonicalPolicyPublishes(policy) && !excluded.has(id))
      .map(([id]) => id),
  );
}

export function canDeleteManagedDomain(
  domain: Readonly<{
    id: string;
    canonicalPolicy: CmsCanonicalPolicy;
  }>,
  input: Readonly<{
    allowed: boolean;
    independentIds: ReadonlySet<string>;
  }>,
) {
  return (
    input.allowed &&
    (!canonicalPolicyPublishes(domain.canonicalPolicy) || input.independentIds.size > 1)
  );
}

export function planDomainBatchDelete<
  T extends Readonly<{
    id: string;
    host: string;
    canonicalPolicy: CmsCanonicalPolicy;
  }>,
>(domains: readonly T[], independentIds: ReadonlySet<string>) {
  const selectedIndependent = domains.filter(
    (domain) =>
      canonicalPolicyPublishes(domain.canonicalPolicy) && independentIds.has(domain.id),
  );
  const kept =
    independentIds.size - selectedIndependent.length < 1
      ? [...selectedIndependent].sort((left, right) =>
          left.host.localeCompare(right.host),
        )[0]
      : undefined;
  return {
    targets: kept
      ? domains.filter((domain) => domain.id !== kept.id)
      : [...domains],
    kept,
  };
}

export function reorderDomainPage<T extends Readonly<{ id: string }>>(
  items: readonly T[],
  page: readonly T[],
  nextPage: readonly T[],
) {
  if (!page.length || page.length !== nextPage.length) return undefined;
  const start = items.findIndex((item) => item.id === page[0]?.id);
  if (start < 0) return undefined;
  const pageIds = new Set(page.map((item) => item.id));
  const slice = items.slice(start, start + page.length);
  if (slice.length !== page.length || slice.some((item) => !pageIds.has(item.id))) return undefined;
  const nextIds = new Set(nextPage.map((item) => item.id));
  if ([...pageIds].some((id) => !nextIds.has(id))) return undefined;
  const byId = new Map(items.map((item) => [item.id, item]));
  const next = items.slice();
  next.splice(start, page.length, ...nextPage.map((item) => byId.get(item.id) ?? item));
  if (next.every((item, index) => item.id === items[index]?.id)) return undefined;
  return next;
}

export function isLastIndependentDomain(
  domain: Readonly<{
    id: string;
    canonicalPolicy: CmsCanonicalPolicy;
  }>,
  independentIds: ReadonlySet<string>,
) {
  return independentIds.size === 1 && independentIds.has(domain.id);
}

export function createEmptyDomainFormValues(): DomainFormValues {
  return {
    host: "",
    defaultLocale: DOMAIN_DEFAULT_LOCALE_VALUE,
    canonicalPolicy: "independent",
    redirectTo: "",
    redirectStatusCode: "302",
    recoveryEnabled: false,
    indexNowFileId: "",
  };
}

export function buildDomainFormValues(domain: DomainRow): DomainFormValues {
  return {
    host: domain.host,
    defaultLocale: domain.defaultLocale ?? DOMAIN_DEFAULT_LOCALE_VALUE,
    canonicalPolicy: domain.canonicalPolicy,
    redirectTo: domain.redirectTo ?? "",
    redirectStatusCode: cmsRedirectStatusCodeName(domain.redirectStatusCode),
    recoveryEnabled: domain.recoveryEnabled,
    indexNowFileId: domain.indexNowFileId ?? "",
  };
}

export function normalizeDomainFormValues(
  values: DomainFormValues,
): DomainFormValues {
  const canonicalPolicy = values.canonicalPolicy;
  return {
    ...values,
    host: values.host.trim().toLowerCase().replace(/\.$/, ""),
    defaultLocale: normalizeDomainLocale(values.defaultLocale),
    redirectTo: canonicalPolicyRedirects(canonicalPolicy) || values.recoveryEnabled ? values.redirectTo.trim() : "",
    redirectStatusCode: canonicalPolicyRedirects(canonicalPolicy)
      ? cmsRedirectStatusCodeName(cmsRedirectStatusCodeValue(values.redirectStatusCode))
      : "302",
    recoveryEnabled: canonicalPolicyPublishes(canonicalPolicy) && values.recoveryEnabled,
    indexNowFileId: canonicalPolicyPublishes(canonicalPolicy) ? values.indexNowFileId : "",
  };
}

export function toDomainMutationPayload(
  values: DomainFormValues,
): Omit<CmsDomainCreate, "siteId"> {
  const normalized = normalizeDomainFormValues(values);
  return {
    host: normalized.host,
    defaultLocale:
      normalized.defaultLocale === DOMAIN_DEFAULT_LOCALE_VALUE
        ? null
        : normalized.defaultLocale,
    canonicalPolicy: normalized.canonicalPolicy,
    ...(canonicalPolicyRedirects(normalized.canonicalPolicy)
      ? {
          redirectTo: normalized.redirectTo,
          redirectStatusCode: cmsRedirectStatusCodeValue(normalized.redirectStatusCode),
        }
      : {
          redirectTo: normalized.recoveryEnabled ? normalized.redirectTo : null,
          redirectStatusCode: null,
        }),
    recoveryEnabled: normalized.recoveryEnabled,
    indexNowFileId: canonicalPolicyPublishes(normalized.canonicalPolicy) && normalized.indexNowFileId
      ? normalized.indexNowFileId
      : null,
  };
}

export function domainHostError(host: string) {
  if (!domainHostPattern.test(host)) return msg("Enter a bare hostname");
  return undefined;
}

export function domainLocaleError(
  locale: string,
  supportedLocales: readonly string[],
) {
  if (locale === DOMAIN_DEFAULT_LOCALE_VALUE) return undefined;
  if (!domainLocalePattern.test(locale)) return msg("Invalid locale");
  if (!supportedLocales.some((item) => item.toLowerCase() === locale)) {
    return msg("Domain locale must be supported by the site");
  }
  return undefined;
}

export function getDomainRedirectError(domain: DomainFormValues) {
  if (!canonicalPolicyRedirects(domain.canonicalPolicy)) return undefined;
  if (!domain.redirectTo) return msg("Alias domains require a redirect target");
  if (domain.redirectTo.length > DOMAIN_REDIRECT_MAX_LENGTH) {
    return msg("Enter a shorter redirect URL");
  }

  if (/[\u0000-\u001f\u007f]/.test(domain.redirectTo)) return msg("Enter an absolute HTTP(S) URL");
  try {
    const base = domain.redirectTo.replace(/\$\{path\}$/, "");
    if (!/^https?:\/\/[^/@:%?#]+(?:\/[^?#]*)?$/i.test(base) || /[{}\\\s]/.test(base)) return msg("Invalid redirect template");
    const target = new URL(base);
    if (
      !["http:", "https:"].includes(target.protocol) ||
      target.username ||
      target.password
    ) {
      return msg("Enter an absolute HTTP(S) URL without credentials");
    }
    const targetHost = target.host.toLowerCase().replace(/\.$/, "");
    if (!domainHostPattern.test(targetHost)) return msg("Invalid redirect template");
    const path = target.pathname.toLowerCase().replace(/\/{2,}/g, "/").replace(/\/$/, "") || "/";
    if ((target.protocol + "//" + targetHost + path).length > DOMAIN_REDIRECT_MAX_LENGTH) return msg("Enter a shorter redirect URL");
    if (targetHost === domain.host) return msg("Redirect target cannot use the same host");
  } catch {
    return msg("Enter an absolute HTTP(S) URL");
  }
  return undefined;
}

export function redirectTargetHost(redirectTo: string) {
  try {
    return new URL(redirectTo.replace(/\$\{path\}$/, "")).hostname.toLowerCase().replace(/\.$/, "");
  } catch {
    return "";
  }
}

export function domainPreview(values: DomainFormValues, saved?: string | null): [string, string | null][] {
  const restoring = values.canonicalPolicy === "independent" && values.recoveryEnabled;
  const template = restoring ? saved : values.redirectTo?.trim();
  if (!template || getDomainRedirectError({ ...values, canonicalPolicy: "alias", redirectTo: template })) return [];
  const variable = template.endsWith("${path}");
  const target = new URL(template.replace(/\$\{path\}$/, ""));
  target.hostname = redirectTargetHost(template);
  const prefix = target.pathname.toLowerCase().replace(/\/{2,}/g, "/").replace(/\/$/, "");
  const rows: [string, string | null][] = [];
  for (const example of ["/", "/products", "/products?id=1"]) {
    const arrival = (prefix + (variable && example !== "/" ? example : "") || "/");
    if (restoring) {
      const returned = "https://" + values.host + (variable ? example : arrival);
      if (!rows.some(([path]) => path === arrival)) rows.push([arrival, returned + (returned.includes("?") ? "&" : "?") + "restore=1"]);
    } else rows.push([example, target.origin + arrival]);
  }
  if (restoring && (prefix || !variable)) rows.push([prefix ? prefix + "-extra" : "/other", null]);
  return rows;
}

export function canRecover(domain: DomainRow | undefined, domains: readonly DomainRow[], site?: Pick<DomainSiteRow, "defaultLocale" | "localeRouting">) {
  if (!domain?.redirectTo) return false;
  if (domain.recoveryEnabled) return true;
  if (domain.canonicalPolicy !== "alias" || domain.redirectStatusCode !== 301) return false;
  const host = redirectTargetHost(domain.redirectTo);
  if (!host) return false;
  const target = domains.find(item => item.id !== domain.id && item.host === host);
  if (!target || target.canonicalPolicy !== "independent" || target.recoveryEnabled) return false;
  if (site?.localeRouting !== "path") return true;
  const prefix = new URL(domain.redirectTo.replace(/\$\{path\}$/, "")).pathname.toLowerCase().replace(/\/{2,}/g, "/").replace(/\/$/, "");
  return prefix !== "/" + (target.defaultLocale ?? site.defaultLocale);
}

function normalizeDomainLocale(locale: string) {
  if (!locale || locale === DOMAIN_DEFAULT_LOCALE_VALUE) return DOMAIN_DEFAULT_LOCALE_VALUE;
  return locale.trim().toLowerCase();
}

export function sameDomainRecord(
  current: DomainRow,
  next: DomainRow,
) {
  return (
    current.revision === next.revision &&
    current.host === next.host &&
    current.defaultLocale === next.defaultLocale &&
    current.canonicalPolicy === next.canonicalPolicy &&
    current.redirectTo === next.redirectTo &&
    current.redirectStatusCode === next.redirectStatusCode &&
    current.recoveryEnabled === next.recoveryEnabled &&
    current.indexNowFileId === next.indexNowFileId
  );
}

export function domainLocaleOptions(
  localeOptions: readonly FormFieldOption[],
  supportedLocales: readonly string[],
): FormFieldOption[] {
  const supported = [
    ...new Set(
      supportedLocales
        .map((locale) => locale.trim().toLowerCase())
        .filter(Boolean),
    ),
  ];
  const options = localeOptions.filter((option) =>
    supported.includes(String(option.value)),
  );
  const seen = new Set(options.map((option) => String(option.value)));
  for (const locale of supported) {
    if (!seen.has(locale)) options.push({ label: locale, value: locale });
  }
  return options;
}

export function domainLocaleLabel(
  locale: string | null,
  localeOptions: readonly FormFieldOption[],
) {
  if (!locale) return msg("Use source locale");
  return getEnumOptionLabel(localeOptions, locale);
}
