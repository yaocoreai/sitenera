import { canonicalPolicyPublishesValue } from "../../contract/canonical-policy.ts";
import type { SiteLocaleRouting } from "../../contract/locale-routing.ts";
import { SERVICE_ORIGIN } from "@admin/api/http/origin";
import { publicLocalizedPath } from "./locale-path";

export { publicLocalePath, publicLocalizedPath } from "./locale-path";

const previewAddress = new URL("/_preview_", SERVICE_ORIGIN);

export const cmsPreviewUrl = previewAddress.href;

export const cmsPreviewHostname = previewAddress.hostname;

export function publicSiteUrl(host: string, path = "/") {
  const site = new URL(SERVICE_ORIGIN);
  const port = site.hostname === host && site.port ? `:${site.port}` : "";
  return new URL(path, `${site.protocol}//${host}${port}`);
}

export function publicPageHref(
  pagePath: string,
  locale: string | undefined,
  site: Readonly<{
    defaultLocale: string;
    supportedLocales: readonly string[];
    localeRouting?: SiteLocaleRouting;
    domains: readonly { host: string; canonicalPolicy: string; defaultLocale?: string | null }[];
    publicOrigin?: string;
  }>,
) {
  const language = (locale?.trim() || site.defaultLocale).toLowerCase();
  const devOrigin = unmatchedPublicOrigin(site);
  if (devOrigin) {
    const independent = site.domains.filter((domain) => canonicalPolicyPublishesValue(domain.canonicalPolicy));
    const domain = independent[0] ?? { defaultLocale: site.defaultLocale };
    const path = publicLocalizedPath(pagePath, language, domain, site);
    return new URL(path, devOrigin.endsWith("/") ? devOrigin : `${devOrigin}/`).href;
  }
  const served = site.localeRouting === "host" ? domainForLanguage(site, language) : servedDomain(site);
  if (!served) return undefined;
  const path = publicLocalizedPath(pagePath, language, served.domain, site);
  if (served.origin) return new URL(path, served.origin.endsWith("/") ? served.origin : `${served.origin}/`).href;
  return publicSiteUrl(served.domain.host, path).href;
}

export function publicRecordHref(
  path: string,
  site: Readonly<{
    domains: readonly { host: string; canonicalPolicy: string }[];
    publicOrigin?: string;
  }>,
  domainHost?: string,
) {
  const served = servedDomain(site);
  if (served?.origin && (!domainHost || domainHost === served.domain.host)) {
    return new URL(path, served.origin.endsWith("/") ? served.origin : `${served.origin}/`).href;
  }
  if (!domainHost) return undefined;
  const devOrigin = unmatchedPublicOrigin(site);
  if (devOrigin) return new URL(path, devOrigin.endsWith("/") ? devOrigin : `${devOrigin}/`).href;
  return publicSiteUrl(domainHost, path).href;
}

function unmatchedPublicOrigin(site: Readonly<{
  domains: readonly { host: string; canonicalPolicy: string }[];
  publicOrigin?: string;
}>) {
  const origin = site.publicOrigin;
  if (!origin) return undefined;
  try {
    const host = new URL(origin).hostname.toLowerCase().replace(/\.$/, "");
    const saved = site.domains.some((domain) => canonicalPolicyPublishesValue(domain.canonicalPolicy) && domain.host === host);
    return saved ? undefined : origin;
  } catch {
    return undefined;
  }
}

function domainForLanguage(
  site: Readonly<{
    defaultLocale: string;
    supportedLocales: readonly string[];
    domains: readonly { host: string; canonicalPolicy: string; defaultLocale?: string | null }[];
    publicOrigin?: string;
  }>,
  locale: string,
) {
  const independent = site.domains.filter((domain) => canonicalPolicyPublishesValue(domain.canonicalPolicy));
  const source = site.defaultLocale.trim().toLowerCase();
  const supported = new Set(site.supportedLocales.map((item) => item.trim().toLowerCase()));
  const domain = independent.find((item) => {
    const domainLocale = item.defaultLocale?.trim().toLowerCase() ?? "";
    return (domainLocale && supported.has(domainLocale) ? domainLocale : source) === locale;
  });
  if (!domain) return undefined;
  const origin = site.publicOrigin;
  if (!origin) return { domain, origin: undefined };
  try {
    const host = new URL(origin).hostname.toLowerCase().replace(/\.$/, "");
    return { domain, origin: host === domain.host ? origin : undefined };
  } catch {
    return { domain, origin: undefined };
  }
}

function servedDomain(
  site: Readonly<{
    domains: readonly { host: string; canonicalPolicy: string; defaultLocale?: string | null }[];
    publicOrigin?: string;
  }>,
) {
  const independent = site.domains.filter((domain) => canonicalPolicyPublishesValue(domain.canonicalPolicy));
  const origin = site.publicOrigin;
  if (origin) {
    try {
      const host = new URL(origin).hostname.toLowerCase().replace(/\.$/, "");
      const matched = independent.find((domain) => domain.host === host);
      if (matched) return { domain: matched, origin };
    } catch {
      return undefined;
    }
    const domain = independent[0];
    return domain ? { domain, origin } : undefined;
  }
  const domain = independent[0];
  return domain ? { domain, origin: undefined } : undefined;
}
