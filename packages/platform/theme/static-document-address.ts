import { redirectForVisitorPath } from "./visitor-path.ts";

const addressesByConfiguration = new Map<string, Readonly<{ urls: ReadonlySet<string>; origins: ReadonlySet<string> }>>();

export function staticDocumentAddress(address: string) {
  const url = URL.parse(address);
  if (!url || url.protocol !== "https:" || url.username || url.password || url.search || url.hash ||
      url.pathname.startsWith("/_") || /^\/storage(?:\/|$)/.test(url.pathname) ||
      redirectForVisitorPath(url.pathname, "")) return;
  return url;
}

export function matchesStaticDocumentAddress(configured: unknown, address: string) {
  if (typeof configured !== "string") return false;
  const { urls, origins } = configuredStaticAddresses(configured);
  if (urls.has(address)) return true;
  const url = origins.size ? staticDocumentAddress(address) : undefined;
  return !!url && origins.has(url.origin);
}

export function staticDocumentOrigins(configured: unknown) {
  if (typeof configured !== "string") return [];
  return [...configuredStaticAddresses(configured).origins];
}

export function staticDocumentUrls(configured: unknown) {
  if (typeof configured !== "string") return [];
  return [...configuredStaticAddresses(configured).urls].filter(value => staticDocumentAddress(value)?.href === value);
}

export function configuredStaticAddresses(configuration: string) {
  const cached = addressesByConfiguration.get(configuration);
  if (cached) return cached;
  const urls = new Set<string>();
  const origins = new Set<string>();
  for (const entry of configuration.split(",")) {
    const value = entry.trim();
    if (!value.endsWith("/*")) {
      urls.add(value);
      continue;
    }
    const url = URL.parse(value);
    if (url?.protocol === "https:" && value === url.origin + "/*") origins.add(url.origin);
  }
  const addresses = { urls, origins };
  if (addressesByConfiguration.size >= 4) addressesByConfiguration.delete(addressesByConfiguration.keys().next().value!);
  addressesByConfiguration.set(configuration, addresses);
  return addresses;
}
