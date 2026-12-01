import { maximumCacheKeyLength } from "../cache/limits.ts";
import type { FileCache } from "@platform/http/file-cache.ts";

export const documentGenerationKey = "page-document-generation:entries";
export const entryDocumentGenerationKey = documentGenerationKey;
export const localeRoutingCacheGenerationKey = "page-document-generation:locales";
export const htmlDocumentGenerationKey = "page-document-generation:html";

export function publicHostCacheKey(host: string) {
  return `host:${host}`;
}

export function pageDocumentPathGenerationKey(host: string, path: string) {
  const key = `page-document-generation:path:${host}${path}`;
  return key.length <= maximumCacheKeyLength ? key : undefined;
}

export function htmlDocumentPathGenerationKey(host: string, path: string) {
  const key = `${htmlDocumentGenerationKey}:${host}${path}`;
  return key.length <= maximumCacheKeyLength ? key : undefined;
}

export function cmsPageCacheTag(siteId: string, pageId: string) {
  return `cms:site:${siteId}:page:${pageId}`;
}

export const documentTranslationGenerationHeader = "x-cms-document-translation-generation";
export const documentLocaleHeader = "x-cms-document-locale";
export const warmDocumentCacheHeader = "x-sitenera-warm-document";
export const documentEdgeCacheStatus = "x-sitenera-edge-cache";
export function translationLocaleGenerationKey(locale: string) {
  return "cms-translation-generation:" + locale.toLowerCase();
}

export function applyNoStore(headers: Headers, requestId: string) {
  headers.set("cache-control", "no-store");
  headers.set("x-request-id", requestId);
}

export function applyPublicCache(headers: Headers, cache: FileCache) {
  headers.set("cache-control", `public, max-age=${cache.browserTtlSeconds}`);
  headers.set(
    "cloudflare-cdn-cache-control",
    `public, max-age=${cache.sharedTtlSeconds}, stale-while-revalidate=${cache.staleWhileRevalidateSeconds}`,
  );
  if (!cache.surrogateKeys.length) return;
  headers.set("surrogate-key", cache.surrogateKeys.join(" "));
  headers.set("cache-tag", cache.surrogateKeys.join(","));
}

export function ifNoneMatchMatches(value: string | null, etag: string) {
  if (!value) return false;
  if (value.trim() === "*") return true;
  const item = /[\t ]*(?:,|(?:W\/)?("[\x21\x23-\x7e\x80-\xff]*")[\t ]*(?:,|$))/gy;
  const target = etag.startsWith("W/") ? etag.slice(2) : etag;
  let end = 0;
  let matches = false;
  for (let next = item.exec(value); next; next = item.exec(value)) {
    end = item.lastIndex;
    matches ||= next[1] === target;
  }
  return matches && !value.slice(end).trim();
}
