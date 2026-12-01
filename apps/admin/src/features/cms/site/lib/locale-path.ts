import { canonicalPolicyPublishesValue } from "../../contract/canonical-policy.ts";
import type { SiteLocaleRouting } from "../../contract/locale-routing.ts";

type LocaleSite = Readonly<{
  defaultLocale: string;
  supportedLocales: readonly string[];
  localeRouting?: SiteLocaleRouting;
}>;

export function publicLocalePath(
  locale: string,
  domain: Readonly<{ defaultLocale?: string | null }>,
  site: LocaleSite,
) {
  if (site.localeRouting === "host") return "/";
  const current = locale.trim().toLowerCase();
  return current && current !== unprefixedPublicLocale(domain, site) ? `/${current}` : "/";
}

export function publicLocalizedPath(
  pagePath: string,
  locale: string,
  domain: Readonly<{ defaultLocale?: string | null }>,
  site: LocaleSite,
) {
  const normalized = (pagePath.startsWith("/") ? pagePath : `/${pagePath}`).split(/[?#]/, 1)[0] || "/";
  const stripped = normalized.length > 1 && normalized.endsWith("/") ? normalized.replace(/\/+$/, "") || "/" : normalized;
  const prefix = publicLocalePath(locale, domain, site);
  if (prefix === "/" || stripped === prefix || stripped.startsWith(`${prefix}/`)) return stripped;
  return stripped === "/" ? prefix : `${prefix}${stripped}`;
}

export function previewLocaleDomain<T extends { id: string; host: string; canonicalPolicy: string }>(domains: readonly T[], requestHost: string) {
  const independent = domains.filter((domain) => canonicalPolicyPublishesValue(domain.canonicalPolicy));
  const host = requestHost.trim().toLowerCase().replace(/\.$/, "");
  const matched = host ? independent.find((domain) => domain.host.trim().toLowerCase().replace(/\.$/, "") === host) : undefined;
  if (matched) return matched;
  return independent[0];
}

export function previewLocalizedPath(
  pagePath: string,
  locale: string,
  domains: readonly { id: string; host: string; canonicalPolicy: string; defaultLocale?: string | null }[],
  requestHost: string,
  site: LocaleSite,
) {
  const domain = previewLocaleDomain(domains, requestHost) ?? {};
  const routed = site.localeRouting === "host" && locale.trim().toLowerCase() !== unprefixedPublicLocale(domain, site)
    ? { ...site, localeRouting: undefined }
    : site;
  return publicLocalizedPath(pagePath, locale, domain, routed);
}

export function previewEditorPath(
  pagePath: string | undefined,
  contentLocale: string,
  domains: readonly { id: string; host: string; canonicalPolicy: string; defaultLocale?: string | null }[],
  requestHost: string,
  site: LocaleSite,
) {
  if (!pagePath) return pagePath;
  const locale = contentLocale.trim().toLowerCase() || site.defaultLocale.trim().toLowerCase();
  if (!locale) return pagePath;
  const host = requestHost.trim().toLowerCase().replace(/\.$/, "");
  const onDomain = domains.some((domain) => canonicalPolicyPublishesValue(domain.canonicalPolicy) && domain.host.trim().toLowerCase().replace(/\.$/, "") === host);
  return previewLocalizedPath(pagePath, locale, domains, requestHost, onDomain ? site : { ...site, localeRouting: undefined });
}

export function themePreviewAddress(
  issued: Readonly<{ origin: string; ticket: string }>,
  pagePath: string,
  locale: string | undefined,
  site: LocaleSite & Readonly<{
    domains: readonly { host: string; canonicalPolicy: string; defaultLocale?: string | null }[];
  }>,
) {
  const issuedUrl = new URL(issued.origin);
  const independent = site.domains.filter((domain) => canonicalPolicyPublishesValue(domain.canonicalPolicy));
  const issuedHost = domainHost(issuedUrl.hostname);
  const language = locale?.trim().toLowerCase() || undefined;
  const development = !independent.some((domain) => domainHost(domain.host) === issuedHost);
  const routed = development ? { ...site, localeRouting: undefined } : site;
  const domain = !development && language
    ? independent.find((item) => unprefixedPublicLocale(item, routed) === language) ?? independent[0]
    : independent[0];
  const pathSite = routed.localeRouting === "host" && language && domain && unprefixedPublicLocale(domain, routed) !== language
    ? { ...routed, localeRouting: undefined }
    : routed;
  const path = language ? publicLocalizedPath(pagePath, language, domain ?? {}, pathSite) : barePreviewPath(pagePath);
  const origin = !development && domain && domainHost(domain.host) !== issuedHost ? `https://${domain.host}` : issuedUrl.origin;
  const url = new URL(path, `${origin}/`);
  url.search = "";
  url.searchParams.set("ticket", issued.ticket);
  return url.href;
}

function barePreviewPath(pagePath: string) {
  const normalized = (pagePath.startsWith("/") ? pagePath : `/${pagePath}`).split(/[?#]/, 1)[0] || "/";
  return normalized.length > 1 && normalized.endsWith("/") ? normalized.replace(/\/+$/, "") || "/" : normalized;
}

function domainHost(value: string) {
  return value.trim().toLowerCase().replace(/\.$/, "");
}

function unprefixedPublicLocale(
  domain: Readonly<{ defaultLocale?: string | null }>,
  site: LocaleSite,
) {
  const supported = new Set(site.supportedLocales.map((item) => item.trim().toLowerCase()));
  const domainDefault = domain.defaultLocale?.trim().toLowerCase() ?? "";
  return domainDefault && supported.has(domainDefault) ? domainDefault : site.defaultLocale.trim().toLowerCase();
}
