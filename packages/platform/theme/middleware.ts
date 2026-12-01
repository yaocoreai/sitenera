import { maximumCacheKeyLength } from "@platform/cache/limits.ts";
import { publicationCacheBypassed } from "@platform/cache/publication-read.ts";
import { readServiceHost, readWorkersRequestWaitUntil } from "@platform/service/host.ts";
import { isPublishedFilePath } from "@platform/http/sitemap-xml.ts";
import { documentLocaleHeader, documentTranslationGenerationHeader, warmDocumentCacheHeader } from "@platform/http/cache-control.ts";
import { scopesAnalyticsVisitorCookie } from "@platform/http/analytics-visitor-cookie.ts";
import { documentEdgeCacheOrigin, documentEdgeCacheStatus } from "./document-edge-cache.ts";
import { readDocumentArchivePreparation } from "./document-archive-preparation.ts";
import { allowsBrowserConsentDocument, isPublicDocumentCapture, readPublicDocumentCapture } from "./document-capture.ts";
import type { MiddlewareHandler } from "astro";
import { acceptDocumentCache, browserConsentDocumentVary, clearRefusedVisitor, consentVisitModeKey, documentCacheKey, documentCachePaths, documentCacheStoreVaries, documentCacheTtl, documentCacheVary, documentPaginationHeader, documentVirtualPaginationHeader, documentConsentModeHeader, documentConsentVaryHeader, preferredDocumentEncoding, readDocumentCache, readDocumentCacheState, readPreparedBrowserDocument, refererCachedDocument, refererHost, responseVariesByVisitor, revalidateDocumentSnapshot, shouldReadDocumentCache, storeConsentMode, storeDocumentCache, storePreparedDocumentArchive, streamDocumentCache, type DocumentCacheMiss } from "./document-cache.ts";
import { fragmentHeader, publicFragmentName } from "./fragment.ts";
import { redirectForVisitorPath, visitorRequestPath } from "./visitor-path.ts";
import { resolveDocumentVisitor } from "./visitor-place.ts";
import { finishLocalizedDocument, preventLocalizedDocumentCaching, privateLocalizedDocumentCheck } from "./call.ts";
import { claimDocumentRender, claimSharedDocumentRender } from "./document-render.ts";
import { matchesStaticDocumentAddress } from "./static-document-address.ts";

const missingSnapshot = { snapshot: null, locale: null, generation: null };

export function mayReadDocumentCache(request: Request, url: URL) {
  const path = visitorRequestPath(request);
  return request.method === "GET" && !path.startsWith("/_") && !isPublishedFilePath(path) &&
    shouldReadDocumentCache(url) && !redirectForVisitorPath(path, url.search);
}

export const onRequest = (async (context, next) => {
  const path = visitorRequestPath(context.request);
  if (path.startsWith("/_")) return next();
  const host = context.url.hostname.toLowerCase().replace(/\.$/, "");
  const origin = context.url.origin;
  const preparation = readDocumentArchivePreparation(context.request);
  const capture = readPublicDocumentCapture(context.request);
  const warmRequest = context.request.headers.get(warmDocumentCacheHeader);
  const deferEdgeRefill = warmRequest ? undefined : readWorkersRequestWaitUntil();
  const { place, consentMode } = await resolveDocumentVisitor(context.request, context.locals, readClientAddress(context));
  const cacheableUrl = mayReadDocumentCache(context.request, context.url);
  const observedAt = Date.now();
  const referer = context.request.headers.get("referer");
  const sourceHost = refererHost(referer);
  const lookup = !referer || sourceHost ? { request: context.request, origin, search: context.url.search } : undefined;
  const { deployment, environment } = readServiceHost(context.locals);
  const workers = deployment === "workers";
  const allowBrowserConsent = matchesStaticDocumentAddress(environment.CLOUDFLARE_STATIC_BROWSER_CONSENT_URLS, context.request.url) &&
    allowsBrowserConsentDocument(context.request);
  const cf = (context.request as Request & { cf?: { clientAcceptEncoding?: string | null } }).cf;
  const encoding = cacheableUrl && lookup && !context.request.headers.has("range") &&
    !publicFragmentName(context.request.headers.get(fragmentHeader)) && (!workers || documentEdgeCacheOrigin(context.locals, origin))
    ? preferredDocumentEncoding((workers ? cf?.clientAcceptEncoding : undefined) ?? context.request.headers.get("accept-encoding"))
    : undefined;
  const readState = () => readDocumentCacheState(context.locals, place, { host, path }, lookup, consentMode);
  if (cacheableUrl && lookup && allowBrowserConsent && !preparation && !capture?.discoverPagination && capture?.preparedTranslation && !publicationCacheBypassed()) {
    const state = await readState();
    const version = state.localeGeneration;
    if (version && version.generation === capture.preparedTranslation) {
      const { exact } = documentCachePaths(path, context.url.search, state);
      const archive = await readPreparedBrowserDocument(context.locals, host, exact, origin, version);
      if (archive) {
        capture.ready = true;
        return archive;
      }
    }
  }
  let state = cacheableUrl && (!capture?.browserConsent || preparation) ? await readState() : undefined;
  let miss: DocumentCacheMiss | undefined;
  let lookupMiss: DocumentCacheMiss | undefined;
  const report = (candidate: DocumentCacheMiss) => {
    lookupMiss = candidate;
    if (!miss || (miss.reason === "edge_miss" && (candidate.reason !== "edge_miss" || candidate.kv === "hit")) ||
      (miss.reason === "edge_unavailable" && candidate.reason !== "edge_miss" && candidate.reason !== "edge_unavailable")) miss = candidate;
  };
  const reportMiss = (response: Response, locale?: string | null) => {
    if (response.status !== 200 || response.headers.get(documentEdgeCacheStatus) !== "MISS") return;
    const ray = context.request.headers.get("cf-ray");
    const { cf } = context.request as Request & { cf?: { colo?: string } };
    console.info({
      event: "cms_document_cache_miss", host, path: context.url.pathname,
      ray, colo: cf?.colo ?? ray?.match(/-([A-Z]{3})$/)?.[1], locale: miss?.locale ?? locale ?? undefined,
      ...(miss ?? { reason: "edge_miss", edge: "not_checked", kv: "not_checked" }),
    });
  };
  const readCached = async (current: NonNullable<typeof state>) => {
    const canReuse = (response: Response) => !capture || capture.browserConsent || documentCacheTtl(response.headers) > 10;
    const reply = async (response: Response) => {
      if (response.status === 200 && (warmRequest === "1" || warmRequest === "probe")) {
        void response.body?.cancel().catch(() => undefined);
        return new Response(null, { status: 204, headers: { [warmDocumentCacheHeader]: "hit", "cache-control": "no-store" } });
      }
      if (isPublicDocumentCapture(context.request)) response.headers.set(documentEdgeCacheStatus, "HIT");
      const visitor = await clearRefusedVisitor(context.request, response, import.meta.env?.PROD,
        workers && scopesAnalyticsVisitorCookie(environment, host));
      return capture ? visitor : revalidateDocumentSnapshot(context.request, visitor);
    };
    const { exact, virtual } = documentCachePaths(path, context.url.search, current);
    const claimed = current.mode ? documentCacheVary(context.request, current.mode) : "";
    const prefetched = current.prefetched;
    for (const candidate of current.virtual ? [exact, virtual] : [exact]) {
      if (allowBrowserConsent && current.localeGeneration) {
        lookupMiss = undefined;
        const archived = await readDocumentCache(context.locals, host, candidate, browserConsentDocumentVary, origin, report,
          undefined, encoding, current.localeGeneration, deferEdgeRefill, true);
        if (archived && canReuse(archived)) {
          miss = lookupMiss;
          reportMiss(archived);
          return reply(archived);
        }
      }
      if (claimed) {
        lookupMiss = undefined;
        const cached = prefetched && (prefetched.varied ? prefetched.value : missingSnapshot);
        const varied = await readDocumentCache(context.locals, host, candidate, claimed, origin, report, cached, encoding, current.localeGeneration, deferEdgeRefill);
        const allowed = varied && acceptDocumentCache(varied, true) ? refererCachedDocument(varied, host, sourceHost) : undefined;
        if (allowed && canReuse(allowed)) {
          miss = lookupMiss;
          reportMiss(allowed);
          return reply(allowed);
        }
      }
      lookupMiss = undefined;
      const cached = prefetched && !prefetched.varied ? prefetched.value : undefined;
      const shared = await readDocumentCache(context.locals, host, candidate, "", origin, report, cached, encoding, current.localeGeneration, deferEdgeRefill);
      const allowed = shared && acceptDocumentCache(shared, false) ? refererCachedDocument(shared, host, sourceHost) : undefined;
      if (allowed && canReuse(allowed)) {
        miss = lookupMiss;
        reportMiss(allowed);
        if (capture) capture.sharedAcrossVisitors = true;
        return reply(allowed);
      }
    }
  };
  let finish: (() => void) | undefined;
  const cached = !capture?.discoverPagination && !preparation && state && lookup && !publicationCacheBypassed() ? await readCached(state) : undefined;
  if (cached) return cached;
  if (warmRequest === "probe") return new Response(null, { status: 404, headers: { "cache-control": "no-store" } });
  if (!capture?.discoverPagination && !preparation && state && lookup && !publicationCacheBypassed()) {
    const service = !referer && !context.request.headers.has("authorization") ? readServiceHost(context.locals) : undefined;
    if (service && service.deployment !== "workers") {
      const { virtual } = documentCachePaths(path, context.url.search, state);
      const variant = documentCacheVary(context.request, state.mode ?? "");
      const documentKey = documentCacheKey(host, virtual, variant, origin);
      const key = documentKey + "\n" + consentVisitModeKey(place);
      const flight = documentKey.length <= maximumCacheKeyLength ? claimDocumentRender(key) : undefined;
      if (flight?.wait) {
        await flight.wait;
        state = await readState();
        const ready = await readCached(state);
        if (ready) return ready;
      }
      finish = flight?.finish;
      if (flight?.finish) {
        const finishLocal = flight.finish;
        const shared = await claimSharedDocumentRender(service, key, flight.done);
        if (shared) {
          finish = () => {
            finishLocal();
            void shared.release?.().catch(() => undefined);
          };
          try {
            state = await readState();
            const ready = await readCached(state);
            if (ready) {
              finish();
              return ready;
            }
          } catch (error) {
            finish();
            throw error;
          }
        }
      }
    }
  }
  const { exact: documentPath, virtual: virtualPath } = documentCachePaths(path, context.url.search, state);
  const claimed = state?.mode ? documentCacheVary(context.request, state.mode) : "";
  let finishOnStream = false;
  try {
    const rendered = await next();
    const checkAfterStreaming = responseVariesByVisitor(rendered)
      ? privateLocalizedDocumentCheck(context.locals, rendered)
      : undefined;
    const response = checkAfterStreaming ? rendered : await finishLocalizedDocument(context.locals, rendered);
    const locale = response.headers.get(documentLocaleHeader);
    response.headers.delete(documentLocaleHeader);
    const translationGeneration = response.headers.get(documentTranslationGenerationHeader);
    response.headers.delete(documentTranslationGenerationHeader);
    const canonicalPage = response.headers.get(documentPaginationHeader) === "1";
    response.headers.delete(documentPaginationHeader);
    const virtual = response.headers.get(documentVirtualPaginationHeader) === "1";
    response.headers.delete(documentVirtualPaginationHeader);
    const mode = response.headers.get("x-cms-document-cache");
    const consentVary = response.headers.get(documentConsentVaryHeader);
    const payloadMode = response.headers.get(documentConsentModeHeader) ?? "";
    response.headers.delete("x-cms-document-cache");
    response.headers.delete(documentConsentVaryHeader);
    response.headers.delete(documentConsentModeHeader);
    if (publicationCacheBypassed()) {
      preventLocalizedDocumentCaching(response.headers);
      return response;
    }
    const cacheableResponse = mode === "public" && cacheableUrl && (!context.url.search || (canonicalPage && response.status === 200));
    const storePath = virtual ? virtualPath : documentPath;
    if (capture?.browserConsent) {
      const supportedVary = (response.headers.get("vary") ?? "").split(",").every(name =>
        /^(?:cookie|cf-ipcountry|cf-region-code|accept-encoding)?$/i.test(name.trim()));
      if (!cacheableResponse || response.status !== 200 || !response.body ||
          (locale && translationGeneration === null) || !supportedVary ||
          /(?:^|,)\s*no-store\b/i.test(response.headers.get("cache-control") ?? "")) return response;
      if (preparation && (preparation.candidate.locale !== locale || preparation.candidate.generation !== translationGeneration)) return response;
      const ttl = documentCacheTtl(response.headers);
      response.headers.delete("vary");
      return streamDocumentCache(response, async bytes => {
        capture.ready = capture.browserConsentRendered && (!checkAfterStreaming || checkAfterStreaming());
        if (capture.ready && ttl <= 10) capture.ttlSeconds = ttl;
        if (capture.ready && preparation) {
          preparation.ready = await storePreparedDocumentArchive(context.locals, host, storePath, response, [browserConsentDocumentVary], origin,
            preparation.candidate, bytes, true);
        }
      });
    }
    if (capture && !preparation) {
      const completeTranslation = documentCacheTtl(response.headers) > 10;
      if (cacheableResponse && response.status === 200 && response.body && (!locale || translationGeneration !== null) &&
          completeTranslation &&
          /^text\/html\b/i.test(response.headers.get("content-type") ?? "") &&
          !/(?:^|,)\s*no-store\b/i.test(response.headers.get("cache-control") ?? "")) {
        capture.rejection = "HTML stream did not finish within the document capture limit";
        return streamDocumentCache(response, async () => {
          capture.ready = !checkAfterStreaming || checkAfterStreaming();
          capture.rejection = capture.ready ? undefined : "the rendered list is incomplete";
          capture.sharedAcrossVisitors = !responseVariesByVisitor(response);
        });
      }
      capture.rejection = `render mode ${mode ?? "unspecified"}, route cacheable ${cacheableUrl}, ` +
        `translation generation ${translationGeneration === null ? "missing" : "present"}, translation complete ${completeTranslation}`;
    }
    const storeMode = payloadMode || state?.mode || "";
    const storeClaimed = cacheableResponse && storeMode ? documentCacheVary(context.request, storeMode) : claimed;
    const varies = responseVariesByVisitor(response) ? (storeClaimed ? documentCacheStoreVaries(storeClaimed, consentVary) : []) : [""];
    if (preparation) {
      const { candidate } = preparation;
      if (!cacheableResponse || response.status !== 200 || !response.body || !varies.length ||
        candidate.locale !== locale || candidate.generation !== translationGeneration) return response;
      const streamed = streamDocumentCache(response, async bytes => {
        if (checkAfterStreaming && !checkAfterStreaming()) return;
        preparation.ready = await storePreparedDocumentArchive(context.locals, host, storePath, response, varies, origin, candidate, bytes);
      });
      if (checkAfterStreaming) preventLocalizedDocumentCaching(streamed.headers);
      return streamed;
    }
    const consentWrite = payloadMode && payloadMode !== state?.mode ? storeConsentMode(context.locals, place, payloadMode) : undefined;
    if (cacheableResponse) {
      const redirects = response.status === 301 || response.status === 302 || response.status === 307 || response.status === 308;
      if (!locale || translationGeneration !== null || redirects) {
        const translation = locale && translationGeneration !== null ? { locale, generation: translationGeneration || null } : undefined;
        const edge = documentEdgeCacheOrigin(context.locals, origin);
        const store = async (bytes?: Uint8Array) => {
          if (consentWrite) await consentWrite;
          let stored = false;
          for (const vary of varies) {
            // The render can identify a consent variant whose lookup was skipped when the cached consent mode expired.
            const inspectPrevious = edge && vary && vary !== claimed && (!referer || sourceHost) ? report : undefined;
            const observation = edge && state && (!referer || sourceHost) ? {
              path: JSON.stringify([path, context.url.search, virtual]),
              generation: state.documentGeneration,
              observedAt,
              report: (candidate: DocumentCacheMiss) => {
                if (!miss || miss.reason === "edge_miss") miss = miss ? { ...miss, reason: candidate.reason } : candidate;
              },
            } : undefined;
            const saved = await storeDocumentCache(context.locals, host, storePath, response, vary, origin, translation, inspectPrevious, observation, bytes);
            stored ||= saved === true;
          }
          return stored;
        };
        if ((response.status === 200 || response.status === 404) && response.body && varies.length) {
          void consentWrite?.catch(() => undefined);
          if (response.status === 200 && edge && response.headers.get("cache-tag") && /^text\/html\b/i.test(response.headers.get("content-type") ?? "")) {
            response.headers.set(documentEdgeCacheStatus, "MISS");
          }
          const streamed = streamDocumentCache(response, async bytes => {
            if (checkAfterStreaming && !checkAfterStreaming()) return;
            const stored = await store(bytes);
            if (capture && stored && response.status === 200 && /^text\/html\b/i.test(response.headers.get("content-type") ?? "")) {
              capture.ready = true;
              capture.sharedAcrossVisitors = varies.length === 1 && varies[0] === "";
            }
          }, () => {
            reportMiss(response, locale);
            finish?.();
          });
          if (checkAfterStreaming && !capture) preventLocalizedDocumentCaching(streamed.headers);
          finishOnStream = true;
          return streamed;
        }
        await store();
      }
    }
    if (consentWrite) await consentWrite;
    reportMiss(response, locale);
    if (checkAfterStreaming) preventLocalizedDocumentCaching(response.headers);
    return response;
  } finally {
    if (!finishOnStream) finish?.();
  }
}) satisfies MiddlewareHandler;

function readClientAddress(context: { clientAddress?: string }) {
  try {
    return context.clientAddress;
  } catch {
    return undefined;
  }
}
