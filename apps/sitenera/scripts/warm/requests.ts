import { readServiceMode } from "@platform/environment/read.ts";
import { canonicalPolicyPublishesValue, normalizeDomainHost, publicLocalePath, type SiteLocaleRouting } from "@service/app/maintenance.ts";
import type { ServiceMode } from "@service/common/app/context.ts";

export type WarmPlace = "local" | "direct" | "remote";
export type WarmTarget = "standalone" | "container" | "cloudflare";

export function warmServiceMode(
  place: WarmPlace,
  target: WarmTarget,
  environment: Readonly<Record<string, unknown>>,
): ServiceMode {
  if (target === "cloudflare" && place !== "local") return "production";
  return readServiceMode(environment);
}

const manifestPath = "/manifest.webmanifest";

export type WarmDomain = Readonly<{
  host: string;
  defaultLocale: string | null;
  canonicalPolicy: string;
}>;

export type WarmSite = Readonly<{
  status: string;
  defaultLocale: string;
  supportedLocales: readonly string[];
  localeRouting: SiteLocaleRouting;
  publishedThemeId: string | null;
  domains: readonly WarmDomain[];
}>;

export type WarmRequest = Readonly<{ host: string; path: string }>;

export function warmRequests(site: WarmSite, routes: readonly string[], mode: ServiceMode): WarmRequest[] {
  if (site.status !== "active" || !site.publishedThemeId) return [];
  const source = site.defaultLocale.trim().toLowerCase();
  const supported = unique(site.supportedLocales.map((locale) => locale.trim().toLowerCase()).filter(Boolean));
  const locales = supported.length ? supported : [source];
  const domains = site.domains.flatMap((domain) => {
    const host = normalizeDomainHost(domain.host.trim());
    return host ? [{ ...domain, host }] : [];
  });
  const publishing = domains.filter((domain) => canonicalPolicyPublishesValue(domain.canonicalPolicy));
  const selected = mode === "development" ? publishing.slice(0, 1) : publishing;
  const pages = unique(routes.map((path) => path.trim()).filter((path) => path.startsWith("/")));
  const requests: WarmRequest[] = [];
  for (const domain of selected) {
    const unprefixed = domainLocale(domain.defaultLocale, locales, source);
    const bases = pages.length ? pages : ["/"];
    const paths = site.localeRouting === "host"
      ? bases
      : locales.flatMap((locale) => bases.map((path) => publicLocalePath(path, locale, unprefixed)));
    for (const path of unique([...paths, manifestPath])) requests.push({ host: domain.host, path });
  }
  if (mode !== "development") {
    for (const domain of domains) {
      if (canonicalPolicyPublishesValue(domain.canonicalPolicy)) continue;
      requests.push({ host: domain.host, path: "/" });
    }
  }
  return uniqueRequests(requests);
}

function domainLocale(value: string | null, supported: readonly string[], source: string) {
  const locale = value?.trim().toLowerCase() ?? "";
  return locale && supported.includes(locale) ? locale : source;
}

function unique(values: readonly string[]) {
  return [...new Set(values)];
}

function uniqueRequests(requests: readonly WarmRequest[]) {
  const seen = new Set<string>();
  const unique: WarmRequest[] = [];
  for (const request of requests) {
    const key = `${request.host}\n${request.path}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(request);
  }
  return unique.sort((left, right) => left.host.localeCompare(right.host) || left.path.localeCompare(right.path));
}
