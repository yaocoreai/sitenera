import { SERVICE_ORIGIN } from "@admin/api/http/origin";

const serviceAddress = new URL(SERVICE_ORIGIN);
const storedAssetPrefix = `${serviceAddress.origin}/_/`;

/** Service file routes are root-relative. The admin app is a different origin. */
export function cmsAssetBrowserUrl(url: string) {
  if (/^https?:\/\//i.test(url)) return url;
  if (url.startsWith("/")) return new URL(url, serviceAddress).href;
  return url;
}

/** Stored documents keep service file routes root-relative for the public site. */
export function cmsAssetStoredUrl(url: string) {
  if (!/^https?:\/\//i.test(url)) return url;
  try {
    const parsed = new URL(url);
    if (parsed.origin === serviceAddress.origin && parsed.pathname.startsWith("/_/"))
      return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return url;
  }
  return url;
}

export function cmsAssetStoredMarkup(value: string) {
  return value.includes(storedAssetPrefix) ? value.replaceAll(storedAssetPrefix, "/_/") : value;
}
