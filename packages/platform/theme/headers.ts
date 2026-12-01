import { documentLocaleHeader } from "@platform/http/cache-control.ts";
import type { PublicCacheMode } from "./payload.ts";
import { consentBookActive } from "./refs.ts";

export function pageHtmlVaries(payload: Readonly<{ consent?: unknown }>) {
  return consentBookActive(payload.consent);
}

export function applyDocumentHeaders(
  headers: Headers,
  input: Readonly<{
    cache: PublicCacheMode | Readonly<{ mode: PublicCacheMode; tags?: readonly string[] }>;
    translationComplete?: boolean;
    siteId?: string;
    site?: Readonly<{ id?: string }>;
    locale?: string | Readonly<{ code?: string }>;
    personal?: boolean;
  }>,
) {
  const cache = typeof input.cache === "string" ? input.cache : input.cache.mode;
  const siteId = input.siteId || input.site?.id || "";
  const locale = typeof input.locale === "string" ? input.locale : input.locale?.code || "";
  headers.set("x-cms-document-cache", cache);
  if (cache !== "public") {
    headers.set("cache-control", "no-store");
    return;
  }
  if (locale) headers.set(documentLocaleHeader, locale);
  const fresh = input.translationComplete !== false;
  const edge = fresh ? 300 : 10;
  const stale = fresh ? 60 : 0;
  if (input.personal) {
    headers.set("cache-control", fresh ? "private, no-cache" : "private, max-age=0");
    headers.set("vary", "cookie, cf-ipcountry, cf-region-code");
  } else {
    headers.set("cache-control", "public, max-age=0");
    headers.set("cloudflare-cdn-cache-control", `public, max-age=${edge}, stale-while-revalidate=${stale}`);
  }
  const tags = cacheTags(input, siteId, locale);
  if (!tags.length) return;
  headers.set("cache-tag", tags.join(","));
  headers.set("surrogate-key", tags.join(" "));
}

function cacheTags(
  input: Readonly<{ cache: PublicCacheMode | Readonly<{ mode: PublicCacheMode; tags?: readonly string[] }>; siteId?: string }>,
  siteId: string,
  locale: string,
) {
  if (typeof input.cache === "object" && Array.isArray(input.cache.tags)) {
    return input.cache.tags.filter((tag: unknown) => typeof tag === "string" && tag.length > 0 && !/[\u0000-\u001f\u007f]/.test(tag));
  }
  if (!siteId) return [];
  const tags = [`cms:site:${siteId}`];
  if (locale) tags.push(`cms:site:${siteId}:locale:${locale}`);
  return tags;
}
