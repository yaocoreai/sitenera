import { canonicalPolicyPublishesValue } from "@service/features/cms/contract/canonical-policy.ts";
import type { SiteLocaleRouting } from "@service/features/cms/contract/locale-routing.ts";
import type { ServiceMode } from "../../../common/app/context.ts";
import { CmsValidationError } from "../shared.ts";
import { hasHeaderBreak, isSameSitePath } from "../public-path.ts";

export const previewTicketSeconds = 24 * 60 * 60;
/** Renewal cannot pass this instant. A preview ticket is never perpetual. */
export const previewTicketMaxSeconds = 7 * 24 * 60 * 60;

export function publicSiteOrigin(input: Readonly<{
  mode: ServiceMode;
  serviceOrigin?: string;
  domains: readonly { host: string; canonicalPolicy: string }[];
}>) {
  if (input.mode === "development") return httpOrigin(input.serviceOrigin);
  const host = input.domains.find((domain) => canonicalPolicyPublishesValue(domain.canonicalPolicy))?.host;
  return host ? publishedOrigin(input.serviceOrigin, host) : undefined;
}

export function buildPreviewUrl(input: Readonly<{
  mode: ServiceMode;
  serviceOrigin?: string;
  path: string;
  locale?: string;
  site: Readonly<{ defaultLocale: string; supportedLocales: readonly string[]; localeRouting?: SiteLocaleRouting }>;
  domains: readonly { host: string; canonicalPolicy: string; defaultLocale?: string | null }[];
  ticket: string;
}>) {
  const language = input.locale?.trim().toLowerCase();
  if (language && !input.site.supportedLocales.some((item) => item.trim().toLowerCase() === language)) {
    throw new CmsValidationError("Invalid locale");
  }
  const site = input.mode === "development" ? { ...input.site, localeRouting: undefined } : input.site;
  const domain = previewDomain(input.domains, language, input.mode, site);
  if (!domain) throw new CmsValidationError("The current site has no valid preview domain");
  const path = language ? publicLocalizedPath(normalizePreviewPath(input.path), language, domain, site) : normalizePreviewPath(input.path);
  const origin = input.mode === "development" ? httpOrigin(input.serviceOrigin) : publishedOrigin(input.serviceOrigin, domain.host);
  if (!origin) throw new CmsValidationError("Preview origin is unavailable");
  const url = new URL(path, `${origin}/`);
  url.search = "";
  url.searchParams.set("ticket", input.ticket);
  return url.href;
}

function previewDomain(
  domains: readonly { host: string; canonicalPolicy: string; defaultLocale?: string | null }[],
  locale: string | undefined,
  mode: ServiceMode,
  site: Readonly<{ defaultLocale: string; supportedLocales: readonly string[]; localeRouting?: SiteLocaleRouting }>,
) {
  const independent = domains.filter((domain) => canonicalPolicyPublishesValue(domain.canonicalPolicy));
  if (site.localeRouting === "host") {
    const matched = locale ? independent.find((domain) => unprefixedPublicLocale(domain, site) === locale) : undefined;
    return matched ?? independent[0];
  }
  if (mode === "development") return independent[0];
  return (locale ? independent.find((domain) => unprefixedPublicLocale(domain, site) === locale) : undefined) ?? independent[0];
}

function publicLocalizedPath(
  pagePath: string,
  locale: string,
  domain: Readonly<{ defaultLocale?: string | null }>,
  site: Readonly<{ defaultLocale: string; supportedLocales: readonly string[]; localeRouting?: SiteLocaleRouting }>,
) {
  const prefix = publicLocalePath(locale, domain, site);
  if (prefix === "/" || pagePath === prefix || pagePath.startsWith(`${prefix}/`)) return pagePath;
  return pagePath === "/" ? prefix : `${prefix}${pagePath}`;
}

function publicLocalePath(
  locale: string,
  domain: Readonly<{ defaultLocale?: string | null }>,
  site: Readonly<{ defaultLocale: string; supportedLocales: readonly string[]; localeRouting?: SiteLocaleRouting }>,
) {
  return locale && locale !== unprefixedPublicLocale(domain, site) ? `/${locale}` : "/";
}

function unprefixedPublicLocale(
  domain: Readonly<{ defaultLocale?: string | null }>,
  site: Readonly<{ defaultLocale: string; supportedLocales: readonly string[]; localeRouting?: SiteLocaleRouting }>,
) {
  const supported = new Set(site.supportedLocales.map((item) => item.trim().toLowerCase()));
  const domainDefault = domain.defaultLocale?.trim().toLowerCase() ?? "";
  return domainDefault && supported.has(domainDefault) ? domainDefault : site.defaultLocale.trim().toLowerCase();
}

function normalizePreviewPath(value: string) {
  const path = value.trim();
  if (!path.startsWith("/") || path.includes("..") || path.includes("?") || path.includes("#") || hasHeaderBreak(path) || !isSameSitePath(path)) {
    throw new CmsValidationError("Invalid path");
  }
  return path.length > 1 && path.endsWith("/") ? path.replace(/\/+$/, "") || "/" : path;
}

function publishedOrigin(serviceOrigin: string | undefined, host: string) {
  const service = httpUrl(serviceOrigin);
  if (service && service.hostname === host) return service.origin;
  return `https://${host}`;
}

function httpOrigin(value: string | undefined) {
  return httpUrl(value)?.origin;
}

function httpUrl(value: string | undefined) {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return undefined;
    return url;
  } catch {
    return undefined;
  }
}
