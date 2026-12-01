import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { availableDocumentEncoding } from "../http/document-encoding.ts";
import { paginationPath } from "../http/pagination-url.ts";
import { documentGenerationKey, htmlDocumentGenerationKey, htmlDocumentPathGenerationKey, ifNoneMatchMatches, localeRoutingCacheGenerationKey, pageDocumentPathGenerationKey, publicHostCacheKey, translationLocaleGenerationKey } from "@platform/http/cache-control.ts";
import { publicLocalePathPrefix } from "@platform/http/public-locale-path.ts";
import { openCache } from "@platform/cache/index.ts";
import type { LocalizedCacheValue } from "@platform/cache/contracts.ts";
import { readServiceHost } from "@platform/service/host.ts";
import { maximumCacheKeyLength } from "@platform/cache/limits.ts";
import { log } from "@platform/log/index.ts";
import { documentEdgeCacheOrigin, documentEdgeCacheStatus, openDocumentEdgeCache } from "./document-edge-cache.ts";
import { documentArchiveNamespace, openDocumentArchive } from "./document-archive.ts";
import { staticArtifactDocumentHeaders } from "./document-capture.ts";
import { compressDocumentHtml } from "./document-compression.ts";
import { documentVisitorCookie, refusedScopedVisitorCookie, visitorCookieState, visitorMetadataLength, visitorStateFromBytes, type VisitorCookieState } from "./document-visitor.ts";
import type { VisitorPlace } from "./refs.ts";
import { consentCacheToken, consentChoiceCookieName } from "./refs.ts";

export { availableDocumentEncoding, type DocumentEncoding } from "../http/document-encoding.ts";
export { compressDocumentHtml } from "./document-compression.ts";
export { documentVisitorCleanupCookie, documentVisitorCookie, issuedVisitorCookie, refusedVisitorSetCookie, visitorSetCookie,
  visitorStateFromBytes, type VisitorCookieState } from "./document-visitor.ts";

const limit = 1_048_576;
const decodedSnapshotBudget = 8 * limit;
const decodedSnapshotCount = 64;
type StoredDocument = {
  status: number; statusText?: string; headers?: Record<string, string>; body?: string; gzipBody?: string;
  visitor?: unknown; gzipDigest?: string; browserConsent?: true;
  publicationHeaders?: Record<string, string>;
  locale?: string; translationGeneration?: string | null; expiresAt?: number;
};
type DecodedDocument = { bytes: Buffer<ArrayBuffer>; visitor: VisitorCookieState; gzip: boolean; negotiable: boolean; etag?: string };
type DocumentLocaleGeneration = Readonly<{ locale: string; generation: string | null; authoritative?: true }>;
const decodedSnapshots = new Map<string, { raw: string; parsed: StoredDocument; decoded: DecodedDocument; size: number }>();
let decodedSnapshotBytes = 0;
const cachedVisitorCookieStates = new WeakMap<Response, VisitorCookieState>();
const browserConsentSnapshots = new WeakSet<Response>();
const keptHeaders = ["content-type", "cache-control", "cloudflare-cdn-cache-control", "cache-tag", "surrogate-key", "location", "vary"];
export const documentVirtualPaginationHeader = "x-cms-virtual-pagination";
export const documentPaginationHeader = "x-cms-canonical-pagination";
export const documentConsentVaryHeader = "x-cms-consent-vary";
export const documentConsentModeHeader = "x-cms-consent-mode";
export const browserConsentDocumentVary = "browser-consent";

const consentModes = new Set(["opt-in", "opt-out", "open"]);

export function consentCookieValue(request: Request) {
  const cookie = request.headers.get("cookie") ?? "";
  return new RegExp(`(?:^|;)\\s*${consentChoiceCookieName}=([^;]*)`).exec(cookie)?.[1] ?? "";
}

export function documentCacheVary(request: Request, mode: string) {
  const tier = consentModes.has(mode) ? mode : "opt-in";
  return `${tier}|${consentCacheToken(consentCookieValue(request))}`;
}

export function consentVisitModeKey(place: VisitorPlace) {
  return `consent-mode:${place.country}|${place.region}|${place.eu ? "1" : "0"}`;
}

function documentCacheLocale(path: string) {
  return /^\/([a-z]{2,3}-(?:[a-z]{2}|\d{3}|[a-z]{4}(?:-(?:[a-z]{2}|\d{3}))?))(?:\/|$)/.exec(path)?.[1];
}

function cachedDocumentLocale(value: string | null | undefined, host: string, routing: string | null | undefined, prefix: string | undefined) {
  if (!value || routing === undefined) return;
  try {
    const route = JSON.parse(value);
    if (route?.host !== host || route.localeGeneration !== routing || typeof route.documentLocale !== "string" ||
      !/^[a-z0-9-]{1,32}$/.test(route.documentLocale)) return;
    if (!prefix) return route.documentLocale as string;
    if (route.localeRouting === "path" && Array.isArray(route.supportedLocales) && route.supportedLocales.includes(prefix)) return prefix;
  } catch { return undefined; }
}

function canArchiveDocumentLocale(path: string, locale: string) {
  const pathname = path.split(/[? ]/, 1)[0]!;
  return pathname === "/" || publicLocalePathPrefix(pathname) === locale;
}

export async function readDocumentCacheState(
  locals: unknown, place: VisitorPlace, target?: { host: string; path: string },
  lookup?: { request: Request; origin: string; search: string },
  consentMode?: string,
) {
  const page = target && pageDocumentPathGenerationKey(target.host, target.path);
  const htmlPage = target && htmlDocumentPathGenerationKey(target.host, target.path);
  const base = target && paginationPath(target.path)?.base;
  const collection = base && target && pageDocumentPathGenerationKey(target.host, base);
  const htmlCollection = base && target && htmlDocumentPathGenerationKey(target.host, base);
  const cache = await open(locals);
  const edgeOrigin = lookup && documentEdgeCacheOrigin(locals, lookup.origin);
  const mode = edgeOrigin && consentMode && consentModes.has(consentMode) ? consentMode : undefined;
  const keys = [consentVisitModeKey(place), documentGenerationKey, localeRoutingCacheGenerationKey, htmlDocumentGenerationKey] as const;
  const localeHint = edgeOrigin && target && documentCacheLocale(target.path);
  const routedPrefix = edgeOrigin && target && !localeHint ? publicLocalePathPrefix(target.path) : undefined;
  const routedHost = target && (target.path === "/" || routedPrefix) && edgeOrigin && documentArchiveNamespace(locals, edgeOrigin)
    ? target.host : undefined;
  const prefetchedLocale = localeHint || (routedHost ? routedPrefix : undefined);
  const probe = target && lookup && page && !base && cache.getVersionedDocument && !edgeOrigin
    ? storableDocumentCacheKey(target.host, documentCachePaths(target.path, lookup.search).exact, "", "")
    : undefined;
  const consentToken = probe && lookup ? consentCacheToken(consentCookieValue(lookup.request)) : undefined;
  const suffix = probe && lookup ? documentOriginSuffix(lookup.origin) : undefined;
  const prefetched = probe && page && htmlPage && consentToken !== undefined && suffix !== undefined ? await cache.getVersionedDocument?.({
    stateKeys: [...keys, page, htmlPage],
    documentPrefix: probe,
    documentSuffix: suffix,
    consentToken,
    generationPrefix: translationLocaleGenerationKey(""),
  }).catch(() => undefined) : undefined;
  const stateKeys = [
    ...(mode ? keys.slice(1) : keys),
    ...(page && htmlPage ? [page, htmlPage] : []),
    ...(collection && htmlCollection ? [collection, htmlCollection] : []),
    ...(routedHost ? [publicHostCacheKey(routedHost)] : []),
    ...(prefetchedLocale ? [translationLocaleGenerationKey(prefetchedLocale)] : []),
  ];
  const stored = prefetched?.state ?? await cache.getMany(stateKeys);
  const versions = mode ? [mode, ...stored] : stored;
  const [resolvedMode, documents, locales, html, pageGeneration, htmlPageGeneration] = versions;
  let generation = locales ? `${documents ?? ""} locale=${locales}`.trimStart() : documents;
  if (html) generation = `${generation ?? ""} html=${html}`.trimStart();
  if (page && pageGeneration) generation = `${generation ?? ""} page=${pageGeneration}`.trimStart();
  if (htmlPage && htmlPageGeneration) generation = `${generation ?? ""} html-page=${htmlPageGeneration}`.trimStart();
  const parentIndex = page ? 6 : 4;
  let parent = collection && versions[parentIndex];
  const parentHtml = htmlCollection && versions[parentIndex + 1];
  if (parentHtml) parent = `${parent ?? ""} html-page=${parentHtml}`.trimStart();
  const routedLocale = routedHost ? cachedDocumentLocale(stored.at(prefetchedLocale ? -2 : -1), routedHost, locales, routedPrefix) : undefined;
  const locale = localeHint || routedLocale;
  const localeVersion = locale && locale === prefetchedLocale ? stored.at(-1) : routedLocale
    ? await cache.get(translationLocaleGenerationKey(routedLocale)).catch(() => undefined) : undefined;
  const localeGeneration: DocumentLocaleGeneration | undefined = locale && localeVersion !== undefined
    ? { locale, generation: localeVersion, ...(routedLocale ? { authoritative: true as const } : {}) } : undefined;
  return { mode: resolvedMode && consentModes.has(resolvedMode) ? resolvedMode : undefined, generation, documentGeneration: documents, virtual: Boolean(base), parent, prefetched, localeGeneration };
}

export function documentCachePaths(
  path: string, search: string, state?: { virtual: boolean; generation?: string | null; parent?: string | null },
) {
  const exact = path + search + (state?.virtual ? " cms-pagination-path" : " cms-locale-snapshot") +
    (state?.generation ? " " + state.generation : "");
  return { exact, virtual: exact + " virtual" + (state?.parent ? " " + state.parent : "") };
}

export async function storeConsentMode(locals: unknown, place: VisitorPlace, mode: string) {
  if (!consentModes.has(mode)) return;
  await (await open(locals)).put(consentVisitModeKey(place), mode, { expirationTtl: 300 });
}

export function documentCacheConsentVary(vary: string, header: string | null) {
  if (header === null) return vary;
  const consent = header === "." ? "" : header;
  if (consent !== "" && !/^[a-z0-9.+]+$/.test(consent)) return vary;
  const split = vary.lastIndexOf("|");
  if (split < 0) return vary;
  return `${vary.slice(0, split + 1)}${consent}`;
}

export function documentCacheStoreVaries(claimed: string, header: string | null) {
  const stored = documentCacheConsentVary(claimed, header);
  if (header === "." && stored !== claimed) return [stored, claimed];
  return [stored];
}

export function responseVariesByVisitor(response: Response) {
  return (response.headers.get("vary") ?? "").toLowerCase().split(",").some((item) => item.trim() === "cookie");
}

export function acceptDocumentCache(cached: Response, variedKey: boolean) {
  const personal = responseVariesByVisitor(cached);
  return variedKey ? personal : !personal;
}

export function documentCacheHeaders(headers: Headers) {
  const kept: Record<string, string> = {};
  for (const name of keptHeaders) {
    const value = headers.get(name);
    if (value) kept[name] = value;
  }
  return kept;
}

export function documentCacheTtl(headers: Headers) {
  const edge = headers.get("cloudflare-cdn-cache-control") ?? "";
  const browser = headers.get("cache-control") ?? "";
  if (edge) return /(?:^|[,\s])max-age=10(?:$|[,\s])/.test(edge) ? 10 : 300;
  if (/(?:^|[,\s])max-age=0(?:$|[,\s])/.test(browser)) return 10;
  return 300;
}

function isEdgeHtmlSnapshot(status: number, contentType: string | null | undefined) {
  return (status === 200 || status === 404) && /^text\/html\b/i.test(contentType ?? "");
}

export function documentCacheKey(host: string, path: string, vary = "", origin = "") {
  const normalized = `${host}${path.startsWith("/") ? path : `/${path}`}`;
  const scoped = normalized + documentOriginSuffix(origin);
  return vary ? `page-document:${scoped}\n${vary}` : `page-document:${scoped}`;
}

function documentOriginSuffix(origin: string) {
  return origin ? " " + origin : "";
}

export async function clearRefusedVisitor(request: Request, response: Response, secure = false, scoped = false) {
  if (browserConsentSnapshots.has(response)) return response;
  const state = cachedVisitorCookieStates.get(response) ?? visitorCookieState((await response.clone().text()).slice(0, visitorMetadataLength));
  return applyDocumentVisitorCookies(request, response, state, secure, scoped);
}

export function applyDocumentVisitorCookies(request: Request, response: Response, state: VisitorCookieState, secure = false, scoped = false) {
  const line = documentVisitorCookie(request, state, secure, scoped);
  if (!line) return response;
  const headers = new Headers(response.headers);
  headers.append("set-cookie", line);
  const scopedRefusal = scoped ? refusedScopedVisitorCookie(request, state, secure) : undefined;
  if (scopedRefusal) headers.append("set-cookie", scopedRefusal);
  const options: ResponseInit & { encodeBody?: "manual" } = { status: response.status, statusText: response.statusText, headers };
  if (cachedVisitorCookieStates.has(response) && headers.get("content-encoding") === "gzip") options.encodeBody = "manual";
  return new Response(response.body, options);
}

export function shouldReadDocumentCache(url: URL) {
  if (url.pathname === "/.well-known/ard.json" || url.pathname === "/robots.txt") return false;
  if (!url.search) return true;
  const match = /^\?page=([1-9]\d{0,4})$/.exec(url.search);
  return !!match && Number(match[1]) >= 2 && Number(match[1]) <= 10000;
}

export function refererHost(referer: string | null) {
  if (!referer) return undefined;
  try {
    const url = new URL(referer);
    if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
    return url.hostname.toLowerCase().replace(/\.$/, "");
  } catch {
    return undefined;
  }
}

export function variesOnReferer(vary: string | null) {
  return (vary ?? "").toLowerCase().split(",").some((item) => item.trim() === "referer");
}

export function documentCacheAllowsReferer(vary: string | null, requestHost: string, sourceHost: string | undefined) {
  if (!variesOnReferer(vary) || !sourceHost || sourceHost === requestHost) return true;
  return false;
}

export function refererCachedDocument(cached: Response, requestHost: string, sourceHost: string | undefined) {
  if (!documentCacheAllowsReferer(cached.headers.get("vary"), requestHost, sourceHost)) return undefined;
  if (sourceHost && variesOnReferer(cached.headers.get("vary"))) {
    cached.headers.set("cache-control", "no-store");
    cached.headers.delete("cloudflare-cdn-cache-control");
  }
  return cached;
}

export function revalidateDocumentSnapshot(request: Request, response: Response) {
  const validator = request.headers.get("if-none-match");
  const etag = response.headers.get("etag");
  if (!validator || !etag || response.status !== 200 || request.headers.has("range") ||
      [...request.headers.keys()].some(name => name.startsWith("if-") && name !== "if-none-match") ||
      /(?:^|,)\s*no-store\b/i.test(response.headers.get("cache-control") ?? "") || !ifNoneMatchMatches(validator, etag)) return response;

  void response.body?.cancel().catch(() => undefined);
  const headers = new Headers(response.headers);
  for (const name of ["content-type", "content-encoding", "content-length"]) headers.delete(name);
  return new Response(null, { status: 304, headers });
}

export type DocumentCacheMiss = Readonly<{
  reason: "expired" | "locale_generation_changed" | "document_generation_changed" | "edge_miss" | "edge_unavailable" | "invalid_snapshot";
  edge: "hit" | "miss" | "unavailable" | "not_checked";
  kv: "hit" | "miss" | "not_checked";
  locale?: string;
  expiredByMs?: number;
}>;

export function preferredDocumentEncoding(acceptEncoding: string | null): "gzip" | "identity" {
  return availableDocumentEncoding(acceptEncoding, true) ?? "identity";
}

export async function readDocumentCache(
  locals: unknown, host: string, path: string, vary = "", origin = "",
  onMiss?: (miss: DocumentCacheMiss) => void,
  prefetched?: LocalizedCacheValue,
  encoding?: ReturnType<typeof preferredDocumentEncoding>,
  localeGeneration?: DocumentLocaleGeneration,
  deferEdgeRefill?: (task: Promise<void>) => void,
  allowBrowserConsent = false,
): Promise<Response | undefined> {
  const browserConsentArchive = vary === browserConsentDocumentVary;
  if (browserConsentArchive && (!allowBrowserConsent || !localeGeneration)) return;
  const key = storableDocumentCacheKey(host, path, vary, origin);
  if (!key) return undefined;
  const cache = prefetched || browserConsentArchive ? undefined : await open(locals);
  const edgeOrigin = prefetched ? undefined : documentEdgeCacheOrigin(locals, origin);
  const edge = edgeOrigin && await openDocumentEdgeCache(edgeOrigin, key);
  const edgeValue = await edge?.get();
  const localized = prefetched ?? (!edgeOrigin && cache?.getWithLocaleGeneration
    ? await cache.getWithLocaleGeneration(key, translationLocaleGenerationKey("")).catch(() => undefined)
    : undefined);
  const cached = localized ? localized.snapshot : edgeValue ?? await cache?.get(edgeOrigin ? edgeDocumentKvKey(key) : key);
  const edgeState = edgeValue ? "hit" : !edge || edgeValue === null ? "unavailable" : "miss";
  const edgeMiss = edgeState === "unavailable" ? "edge_unavailable" : "edge_miss";
  const report = (reason: DocumentCacheMiss["reason"], details?: Pick<DocumentCacheMiss, "locale" | "expiredByMs">) => {
    if (edgeOrigin) onMiss?.({
      reason, edge: edgeState, kv: edgeValue ? "not_checked" : cached ? "hit" : "miss", ...details,
    });
  };
  try {
    const memoEncoding = encoding ?? (edgeOrigin || readServiceHost(locals).deployment === "workers" ? "worker" : undefined);
    const memoKey = memoEncoding ? memoEncoding + "\0" + key : undefined;
    let stored = cached;
    let memo = memoKey && stored ? decodedSnapshot(memoKey, stored) : undefined;
    let parsed = memo?.parsed ?? (stored ? JSON.parse(stored) as StoredDocument : undefined);
    let archived = false;
    if (edgeOrigin && localeGeneration && (!stored || (localeGeneration.authoritative && parsed?.locale !== localeGeneration.locale) || (parsed?.locale === localeGeneration.locale &&
      (parsed.translationGeneration !== localeGeneration.generation || (parsed.expiresAt !== undefined && parsed.expiresAt <= Date.now()))))) {
      const backup = await openDocumentArchive(locals, edgeOrigin, key, localeGeneration)?.get();
      if (backup) {
        stored = backup;
        archived = true;
        memo = memoKey ? decodedSnapshot(memoKey, backup) : undefined;
        parsed = memo?.parsed ?? JSON.parse(backup) as StoredDocument;
        if (parsed?.locale !== localeGeneration.locale || parsed.translationGeneration !== localeGeneration.generation ||
          parsed.status !== 200 || !Number.isFinite(parsed.expiresAt)) return undefined;
      }
    }
    if (!stored) {
      report(edgeMiss);
      return undefined;
    }
    if (browserConsentArchive !== (parsed?.browserConsent === true)) return;
    if (browserConsentArchive && (parsed?.locale !== localeGeneration?.locale || parsed?.translationGeneration !== localeGeneration?.generation)) return;
    const gzipBody = typeof parsed?.gzipBody === "string" ? parsed.gzipBody : undefined;
    const encodedBody = gzipBody ?? parsed?.body;
    if (!parsed || typeof parsed.status !== "number" || typeof encodedBody !== "string") {
      report("invalid_snapshot");
      return undefined;
    }
    if (parsed.status === 200 && localeGeneration?.authoritative && parsed.locale !== localeGeneration.locale) {
      report("locale_generation_changed", { locale: localeGeneration.locale });
      return undefined;
    }
    const knownGeneration = localized?.locale === parsed.locale ? localized : localeGeneration;
    if (parsed.locale && parsed.translationGeneration !== (knownGeneration?.locale === parsed.locale
      ? knownGeneration.generation
      : await (cache ?? await open(locals)).get(translationLocaleGenerationKey(parsed.locale)))) {
      report("locale_generation_changed", { locale: parsed.locale });
      return undefined;
    }
    if (parsed.expiresAt !== undefined && !Number.isFinite(parsed.expiresAt)) {
      report("invalid_snapshot");
      return undefined;
    }
    const remainingMs = parsed.expiresAt === undefined ? undefined : parsed.expiresAt - Date.now();
    const ttl = remainingMs === undefined ? undefined : Math.floor(remainingMs / 1000);
    if (remainingMs !== undefined && remainingMs <= 0) {
      report("expired", { locale: parsed.locale, expiredByMs: -remainingMs });
      return undefined;
    }
    const headers = new Headers(parsed.headers);
    const decoded = memo?.decoded ?? decodeDocument(parsed, headers, encodedBody, gzipBody !== undefined, encoding);
    if (memoKey && !memo) rememberDecodedSnapshot(memoKey, stored, parsed, decoded);
    const { bytes, visitor, gzip: sendGzip, negotiable, etag } = decoded;
    if (negotiable && !(headers.get("vary") ?? "").split(",").some(item => /^(?:accept-encoding|\*)$/i.test(item.trim()))) {
      headers.append("vary", "Accept-Encoding");
    }
    if (sendGzip) {
      headers.set("content-encoding", "gzip");
      headers.set("content-length", String(bytes.byteLength));
    }
    if (etag) headers.set("etag", etag);
    if (edgeOrigin) {
      const servedFromEdge = edgeValue && !archived;
      if (!servedFromEdge) report(edgeMiss, { locale: parsed.locale });
      if (edge && !servedFromEdge && ttl !== undefined && isEdgeHtmlSnapshot(parsed.status, headers.get("content-type"))) {
        const refill = edge.put(stored, headers.get("cache-tag") ?? "", ttl);
        if (deferEdgeRefill) deferEdgeRefill(refill);
        else await refill;
      }
      headers.set(documentEdgeCacheStatus, servedFromEdge ? "HIT" : "MISS");
      if (servedFromEdge && remainingMs !== undefined) {
        headers.set("age", String(Math.max(0, Math.floor(documentCacheTtl(headers) - remainingMs / 1000))));
      }
    }
    if (parsed.browserConsent === true) {
      headers.set("cache-control", "private, no-cache");
      headers.set("cloudflare-cdn-cache-control", "no-store");
      headers.delete("surrogate-control");
    }
    const options: ResponseInit & { encodeBody?: "manual" } = {
      status: parsed.status,
      ...(typeof parsed.statusText === "string" ? { statusText: parsed.statusText } : {}),
      headers,
    };
    if (sendGzip) options.encodeBody = "manual";
    const response = new Response(bytes, options);
    cachedVisitorCookieStates.set(response, visitor);
    if (parsed.browserConsent === true) browserConsentSnapshots.add(response);
    return response;
  } catch {
    report("invalid_snapshot");
    return undefined;
  }
}

function decodeDocument(parsed: StoredDocument, headers: Headers, encodedBody: string, compressed: boolean, encoding?: "gzip" | "identity"): DecodedDocument {
  const body = base64ToBytes(encodedBody);
  const visitor = validVisitorCookieState(parsed.visitor) ? parsed.visitor : undefined;
  const html = parsed.status === 200 && /^text\/html\b/i.test(headers.get("content-type") ?? "");
  const negotiable = encoding !== undefined && compressed && visitor !== undefined && html && typeof parsed.gzipDigest === "string";
  if (negotiable && encoding === "gzip" && visitor) {
    const digest = gzipSnapshotDigest(body, visitor);
    if (digest === parsed.gzipDigest) return { bytes: body, visitor, gzip: true, negotiable, etag: `W/"cms-gzip-${digest}"` };
  }
  const bytes = compressed ? gunzipSync(body, { maxOutputLength: limit }) : body;
  const etag = html ? `W/"cms-html-${createHash("sha256").update(bytes).digest("hex")}"` : undefined;
  return { bytes, visitor: visitorStateFromBytes(bytes), gzip: false, negotiable, etag };
}

function decodedSnapshot(key: string, raw: string) {
  const entry = decodedSnapshots.get(key);
  if (!entry) return undefined;
  decodedSnapshots.delete(key);
  if (entry.raw !== raw) {
    decodedSnapshotBytes -= entry.size;
    return undefined;
  }
  decodedSnapshots.set(key, entry);
  return entry;
}

function rememberDecodedSnapshot(key: string, raw: string, parsed: StoredDocument, decoded: DecodedDocument) {
  const size = raw.length * 4 + decoded.bytes.byteLength;
  if (size > limit) return;
  const previous = decodedSnapshots.get(key);
  if (previous) decodedSnapshotBytes -= previous.size;
  decodedSnapshots.delete(key);
  decodedSnapshots.set(key, { raw, parsed, decoded, size });
  decodedSnapshotBytes += size;
  for (const [oldest, entry] of decodedSnapshots) {
    if (decodedSnapshotBytes <= decodedSnapshotBudget && decodedSnapshots.size <= decodedSnapshotCount) break;
    decodedSnapshots.delete(oldest);
    decodedSnapshotBytes -= entry.size;
  }
}

type DocumentCacheGenerationObservation = Readonly<{
  path: string;
  generation: string | null;
  observedAt: number;
  report: (miss: DocumentCacheMiss) => void;
}>;

export function streamDocumentCache(response: Response, store: (bytes: Uint8Array) => Promise<void>, settled?: () => void) {
  const reader = response.body?.getReader();
  if (!reader) return response;
  const chunks: Uint8Array[] = [];
  let size = 0;
  let finished = false;
  const release = () => {
    finished = true;
    reader.releaseLock();
  };
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const chunk = await reader.read().catch(error => {
        chunks.length = 0;
        if (!finished) {
          release();
          settled?.();
        }
        throw error;
      });
      if (finished) return;
      if (chunk.done) {
        release();
        if (size <= limit) {
          try {
            await store(chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks, size));
          } catch (error) {
            log.warn({ module: "theme", feature: "document-cache", message: "Unable to cache streamed document", error });
          }
        }
        chunks.length = 0;
        settled?.();
        controller.close();
        return;
      }
      size += chunk.value.byteLength;
      if (size <= limit) chunks.push(chunk.value);
      else chunks.length = 0;
      controller.enqueue(chunk.value);
    },
    async cancel(reason) {
      chunks.length = 0;
      if (!finished) {
        finished = true;
        try {
          await reader.cancel(reason);
        } finally {
          reader.releaseLock();
          settled?.();
        }
      }
    },
  });
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  return new Response(stream, { status: response.status, statusText: response.statusText, headers });
}

export async function storeDocumentCache(
  locals: unknown, host: string, path: string, response: Response, vary = "", origin = "",
  translation?: { locale: string; generation: string | null },
  inspectPrevious?: (miss: DocumentCacheMiss) => void,
  observation?: DocumentCacheGenerationObservation,
  body?: Uint8Array,
) {
  const key = storableDocumentCacheKey(host, path, vary, origin);
  if (!key) return;
  const bytes = body ?? new Uint8Array(await response.clone().arrayBuffer());
  if (bytes.byteLength > limit) return;
  const headers = documentCacheHeaders(response.headers);
  const cache = await open(locals);
  const ttl = documentCacheTtl(response.headers);
  const edgeOrigin = documentEdgeCacheOrigin(locals, origin);
  const { stored, expiresAt } = await encodeStoredDocument(response, bytes, headers, ttl, translation, edgeOrigin ? 6 : 1);
  if (translation && translation.generation !== await cache.get(translationLocaleGenerationKey(translation.locale))) return;
  const edgeHtml = edgeOrigin && headers["cache-tag"] && isEdgeHtmlSnapshot(response.status, headers["content-type"]);
  const edgeDocument = edgeHtml && response.status === 200;
  const kvKey = edgeOrigin ? edgeDocumentKvKey(key) : key;
  if (edgeDocument && inspectPrevious) {
    try {
      const previous = JSON.parse(await cache.get(kvKey) ?? "null") as {
        locale?: string; expiresAt?: number; translationGeneration?: string | null;
      } | null;
      if (previous) {
        const locale = previous.locale;
        const layers = { edge: "not_checked", kv: "hit", locale } as const;
        if (locale && translation?.locale === locale && previous.translationGeneration !== translation.generation) {
          inspectPrevious({ reason: "locale_generation_changed", ...layers });
        } else if (typeof previous.expiresAt === "number" && previous.expiresAt <= Date.now()) {
          inspectPrevious({ reason: "expired", expiredByMs: Date.now() - previous.expiresAt, ...layers });
        }
      }
    } catch {
      // A diagnostic lookup must not prevent the current snapshot from being written.
    }
  }
  const archive = edgeOrigin && edgeDocument && translation && canArchiveDocumentLocale(path, translation.locale)
    ? openDocumentArchive(locals, edgeOrigin, key, translation) : undefined;
  await Promise.all([
    cache.put(kvKey, stored, { expirationTtl: edgeDocument ? ttl + 60 : ttl }),
    archive?.put(stored),
  ]);
  if (edgeDocument && observation) {
    try {
      const identity = JSON.stringify([origin, observation.path, vary]);
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(identity));
      const observationKey = "page-document-generation-observed:" + bytesToBase64(new Uint8Array(digest));
      const [previousValue, current] = await cache.getMany([observationKey, documentGenerationKey]);
      if (current === observation.generation) {
        const previous = JSON.parse(previousValue ?? "null") as { generation?: string | null; expiresAt?: number } | null;
        if (current !== null && previous && (typeof previous.generation === "string" || previous.generation === null) &&
          previous.generation !== current && Number.isFinite(previous.expiresAt) && previous.expiresAt! > observation.observedAt) {
          observation.report({ reason: "document_generation_changed", edge: "not_checked", kv: "not_checked", locale: translation?.locale });
        }
        await cache.put(observationKey, JSON.stringify({ generation: current, expiresAt }), { expirationTtl: ttl + 60 });
      }
    } catch {
      // A diagnostic observation must not interfere with caching the current response.
    }
  }
  if (edgeOrigin && edgeHtml) {
    const edge = await openDocumentEdgeCache(edgeOrigin, key);
    await edge?.put(stored, headers["cache-tag"], ttl);
    response.headers.set(documentEdgeCacheStatus, "MISS");
  }
  return true;
}

export async function storePreparedDocumentArchive(
  locals: unknown, host: string, path: string, response: Response, varies: readonly string[], origin: string,
  version: DocumentLocaleGeneration, bytes: Uint8Array, browserConsent = false,
) {
  const edgeOrigin = documentEdgeCacheOrigin(locals, origin);
  if (!edgeOrigin || response.status !== 200 || bytes.byteLength > limit || !varies.length ||
    !canArchiveDocumentLocale(path, version.locale)) return false;
  const headers = documentCacheHeaders(response.headers);
  if (!headers["cache-tag"] || !/^text\/html\b/i.test(headers["content-type"] ?? "")) return false;
  const archives = varies.map(vary => {
    const key = storableDocumentCacheKey(host, path, vary, origin);
    return key ? openDocumentArchive(locals, edgeOrigin, key, version) : undefined;
  });
  if (!archives.every(archive => archive !== undefined)) return false;
  const ttl = documentCacheTtl(response.headers);
  const publicationHeaders = browserConsent && ttl > 10 ? Object.fromEntries(staticArtifactDocumentHeaders.flatMap(name => {
    const value = response.headers.get(name);
    return value === null ? [] : [[name, value]];
  })) : undefined;
  const { stored } = await encodeStoredDocument(response, bytes, headers, ttl, version, 6, browserConsent, publicationHeaders);
  return (await Promise.all(archives.map(archive => archive.put(stored)))).every(Boolean);
}

export async function readPreparedBrowserDocument(locals: unknown, host: string, path: string, origin: string,
  version: DocumentLocaleGeneration) {
  const edgeOrigin = documentEdgeCacheOrigin(locals, origin);
  if (!edgeOrigin) return;
  const key = storableDocumentCacheKey(host, path, browserConsentDocumentVary, origin);
  const stored = key && await openDocumentArchive(locals, edgeOrigin, key, version)?.get();
  if (!stored) return;
  try {
    const document = JSON.parse(stored) as StoredDocument;
    if (document.status !== 200 || document.browserConsent !== true || document.locale !== version.locale ||
        document.translationGeneration !== version.generation || !document.publicationHeaders ||
        typeof document.expiresAt !== "number" || !Number.isFinite(document.expiresAt) || document.expiresAt <= Date.now() ||
        !/^text\/html\b/i.test(document.publicationHeaders["content-type"] ?? "")) return;
    const compressed = typeof document.gzipBody === "string";
    const encoded = document.gzipBody ?? document.body;
    if (typeof encoded !== "string") return;
    const bytes = base64ToBytes(encoded);
    return new Response(compressed ? gunzipSync(bytes, { maxOutputLength: limit }) : bytes, { headers: document.publicationHeaders });
  } catch { return undefined; }
}

async function encodeStoredDocument(response: Response, bytes: Uint8Array, headers: Record<string, string>, ttl: number,
  translation: DocumentLocaleGeneration | undefined, gzipLevel: number, browserConsent = false,
  publicationHeaders?: Record<string, string>) {
  const encodedBody = await encodeDocumentBody(bytes, headers["content-type"], gzipLevel);
  const expiresAt = Date.now() + ttl * 1000;
  const stored = JSON.stringify({
    ...(translation ? { locale: translation.locale, translationGeneration: translation.generation } : {}),
    ...(browserConsent ? { browserConsent: true } : {}),
    ...(publicationHeaders ? { publicationHeaders } : {}),
    status: response.status,
    statusText: response.statusText,
    headers,
    ...encodedBody,
    expiresAt,
  });
  return { stored, expiresAt };
}

function edgeDocumentKvKey(key: string) {
  return key.replace("\n", " ");
}

function storableDocumentCacheKey(host: string, path: string, vary: string, origin: string) {
  const key = documentCacheKey(host, path, vary, origin);
  return key.length <= maximumCacheKeyLength ? key : undefined;
}

function bytesToBase64(bytes: Uint8Array) {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
}

async function encodeDocumentBody(bytes: Uint8Array, contentType: string | undefined, gzipLevel: number) {
  const compressed = /^text\/html\b/i.test(contentType ?? "") ? await compressDocumentHtml(bytes, gzipLevel) : undefined;
  if (compressed) {
    const visitor = visitorStateFromBytes(bytes);
    return { gzipBody: bytesToBase64(compressed), visitor, gzipDigest: gzipSnapshotDigest(compressed, visitor) };
  }
  return { body: bytesToBase64(bytes) };
}

function validVisitorCookieState(value: unknown): value is VisitorCookieState {
  return Array.isArray(value) && value.length === 4 && typeof value[0] === "boolean" && typeof value[1] === "boolean" &&
    typeof value[2] === "boolean" && Number.isInteger(value[3]) && value[3] >= 0;
}

function gzipSnapshotDigest(bytes: Uint8Array, visitor: VisitorCookieState) {
  return createHash("sha256").update(bytes).update(JSON.stringify(visitor)).digest("hex");
}

function base64ToBytes(value: string) {
  return Buffer.from(atob(value), "latin1");
}

async function open(locals: unknown) {
  const host = readServiceHost(locals);
  return openCache(host.deployment, host.environment);
}
