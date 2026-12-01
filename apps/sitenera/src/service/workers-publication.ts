import { isR2Bucket } from "@platform/storage/r2-contracts.ts";
import { documentEdgeCacheOrigin } from "@platform/theme/document-edge-cache.ts";
import { isRemoteProxyEnabled } from "@platform/remote/env.ts";
import { readWorkersCachePurge } from "@platform/service/host.ts";
import { CmsConflictError, CmsNotFoundError } from "@service/features/cms/shared.ts";
import { retireObsoleteStaticDocument, staticDocumentConfigured, staticDocumentEdgeFirstPurge, staticDocumentOrigins, staticDocumentReleaseStatus, staticDocumentUrls, staticDocumentWorkersCacheTag,
  StaticDocumentSwitchConflict, switchStaticDocumentRelease } from "./static-document-release.ts";
import { registerWorkersPublication } from "./workers-publication-port.ts";
import { workersStaticCacheOrigin } from "./workers-static-cache.ts";
import { publishStaticOriginInventory } from "./static-origin-inventory.ts";

function workersDocumentPurge(environment: Readonly<Record<string, unknown>>, url: URL) {
  if (workersStaticCacheOrigin(environment) !== url.origin ||
      !staticDocumentConfigured(environment.CLOUDFLARE_STATIC_BROWSER_CONSENT_URLS, url)) return staticDocumentEdgeFirstPurge(environment, url);
  return async () => {
    const purge = readWorkersCachePurge();
    if (!purge) throw new Error("The Workers Cache pilot requires a purge-capable execution context");
    const result = await purge({ tags: [await staticDocumentWorkersCacheTag(url)] });
    if (!result || typeof result !== "object" || !("success" in result) || result.success !== true) {
      throw new Error("Cloudflare did not accept the Workers document cache purge");
    }
  };
}

async function regionalWarmRequests(environment: Readonly<Record<string, unknown>>, url: URL) {
  if (!documentEdgeCacheOrigin({ env: environment }, url.origin)) return;
  const { consentCountries, renderWorkersPublicPage } = await import("./public-render.ts");
  return consentCountries.map(country => (input: RequestInfo | URL, init?: RequestInit) =>
    renderWorkersPublicPage(environment, input, country, init));
}

registerWorkersPublication(environment => ({
  async publishTranslationRelease(database, candidate, addresses, signal) {
    const { prepareWorkersTranslationRelease } = await import("./translation-render.ts");
    return prepareWorkersTranslationRelease(environment, database, candidate, addresses, signal);
  },
  ...(!isRemoteProxyEnabled(environment) ? {
    homepageWarmRequests: url => regionalWarmRequests(environment, url),
    ...(environment.CLOUDFLARE_STATIC_DOCUMENT_URLS ? {
      staticDocumentUrls: staticDocumentUrls(environment.CLOUDFLARE_STATIC_DOCUMENT_URLS)
        .filter(address => documentEdgeCacheOrigin({ env: environment }, new URL(address).origin)),
      staticDocumentOrigins: staticDocumentOrigins(environment.CLOUDFLARE_STATIC_DOCUMENT_URLS)
        .filter(origin => documentEdgeCacheOrigin({ env: environment }, origin)),
      async publishStaticOriginInventory(version, origins, addresses) {
        if (!isR2Bucket(environment.STORAGE)) throw new Error("Static public document storage is not configured");
        await publishStaticOriginInventory(environment.STORAGE, version, { origins, addresses });
      },
      async manageStaticDocument(url, command) {
        if (!staticDocumentConfigured(environment.CLOUDFLARE_STATIC_DOCUMENT_URLS, url) ||
            !documentEdgeCacheOrigin({ env: environment }, url.origin)) {
          throw new CmsNotFoundError("Static document management is unavailable for this address");
        }
        const bucket = environment.STORAGE;
        if (!isR2Bucket(bucket)) throw new Error("Static public document storage is not configured");
        if (command.operation === "status") return (await staticDocumentReleaseStatus(bucket, url)) ?? null;
        const purge = workersDocumentPurge(environment, url);
        const usesVersionedCache = !purge && staticDocumentOrigins(environment.CLOUDFLARE_STATIC_DOCUMENT_URLS).includes(url.origin);
        if (!usesVersionedCache && (!purge || (!readWorkersCachePurge() && !staticDocumentEdgeFirstPurge(environment, url)))) {
          throw new CmsConflictError("Worker cache management is unavailable for this address");
        }
        const target = command.operation === "disable" ? null : command.operation === "restore" ? "resume" : "previous";
        try {
          const revision = await switchStaticDocumentRelease(bucket, url, target, { expectedRevision: command.expectedRevision, purge,
            packBrotli: environment.CLOUDFLARE_STATIC_DOCUMENT_INLINE_BROTLI === "true" });
          const release = await staticDocumentReleaseStatus(bucket, url);
          if (release?.revision !== revision || release.edgePublishPending || release.edgePurgePending) {
            throw new CmsConflictError("Static document pointer changed before cache management finished");
          }
          return release;
        } catch (error) {
          if (error instanceof StaticDocumentSwitchConflict) throw new CmsConflictError(error.message);
          throw error;
        }
      },
      async retireObsoleteStaticDocument(url: URL, obsolete: () => Promise<boolean>) {
        const bucket = environment.STORAGE;
        if (!isR2Bucket(bucket)) throw new Error("Static public document storage is not configured");
        await retireObsoleteStaticDocument(bucket, url, obsolete, workersDocumentPurge(environment, url));
      },
      async pageWarmRequests(url: URL) {
        if (!staticDocumentConfigured(environment.CLOUDFLARE_STATIC_DOCUMENT_URLS, url) ||
            !documentEdgeCacheOrigin({ env: environment }, url.origin)) return;
        const bucket = environment.STORAGE;
        if (isR2Bucket(bucket) && (await staticDocumentReleaseStatus(bucket, url))?.disabled) {
          return regionalWarmRequests(environment, url);
        }
        return [];
      },
      async publishWarmedDocument(url, version, current, signal, preparedTranslation, page) {
        const { publishStaticCollection } = await import("./static-document-release.ts");
        if (!staticDocumentConfigured(environment.CLOUDFLARE_STATIC_DOCUMENT_URLS, url) || !documentEdgeCacheOrigin({ env: environment }, url.origin)) return;
        const bucket = environment.STORAGE;
        if (!isR2Bucket(bucket)) throw new Error("Static public document storage is not configured");
        const { renderWorkersPublicPage } = await import("./public-render.ts");
        const renderEnvironment = { ...environment, CLOUDFLARE_STATIC_DOCUMENT_URLS: undefined };
        const purge = workersDocumentPurge(environment, url);
        return publishStaticCollection(bucket, url, version, current, signal, (target, country) =>
          renderWorkersPublicPage(renderEnvironment, target, country, {
            signal, headers: { accept: "text/html", "accept-encoding": "identity" },
          }), { browserConsent: staticDocumentConfigured(environment.CLOUDFLARE_STATIC_BROWSER_CONSENT_URLS, url),
            preparedTranslation, purge, packBrotli: !!purge && environment.CLOUDFLARE_STATIC_DOCUMENT_INLINE_BROTLI === "true", page });
      },
    } : {}),
  } : {}),
}));
