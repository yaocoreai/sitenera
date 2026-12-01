import { CoordinationDurableObjectCore } from "@platform/coordination/durable-object.ts";
import type {
  WorkersQueueBatch,
  WorkersScheduledController,
} from "@sitenera/queue/workers-consumer.ts";
import { runWithWorkersEnvironment } from "@platform/service/host.ts";
import { readWorkersQueueConcurrency } from "@platform/environment/read.ts";
import { readDocumentArchivePreparation } from "@platform/theme/document-archive-preparation.ts";
import { matchesStaticDocumentAddress } from "@platform/theme/static-document-address.ts";
import { isWorkersStaticFrontAddress, serveStaticDocument, staticDocumentFallbackResponse, staticDocumentRequestAddress, staticDocumentTarget,
  workersStaticCampaignMode, workersStaticRouteMayHaveRelease } from "./static-document-release.ts";
import { visitConsentPath, visitConsentResponse, workersConsentPlace } from "./visit-consent.ts";
import { sampleWorkersStaticRoute } from "./workers-static-route-sampling.ts";
import { batchWorkersCachePurge } from "./workers-cache-purge.ts";
import { CoordinationDurableObject, coordinateWorkersCachePurge } from "./workers-purge-coordination.ts";
import { applyWorkersStaticCachePolicy, frontCacheConsentVersion, publishedDocumentEncoding, publishedDocumentEnvelope, returnedPublishedDocument,
  workersStaticCacheOrigin, workersStaticCacheReturningBinding, type PublishedDocumentProps } from "./workers-static-cache.ts";

export { CoordinationDurableObject, CoordinationDurableObjectCore };
export { DocumentVersionPublicationDurableObject } from "@platform/cache/document-version-publisher.ts";
export { DocumentArchiveDurableObject } from "@platform/theme/document-archive.ts";
export { prepareDocumentArchive } from "@platform/theme/document-archive-preparation.ts";
export { publishWorkersTranslationRelease, TranslationPublicationDurableObject } from "./translation-publication.ts";

export async function prepareWorkersTranslationRelease(...args: Parameters<typeof import("./translation-render.ts").prepareWorkersTranslationRelease>) {
  const { prepareWorkersTranslationRelease: prepare } = await import("./translation-render.ts");
  return prepare(...args);
}

export type WorkersExecutionContext = Readonly<{
  waitUntil?(promise: Promise<unknown>): void;
  passThroughOnException?(): void;
  cache?: { purge(options: { tags: string[] }): Promise<unknown> };
  props?: Partial<PublishedDocumentProps>;
  exports?: { default?: (options: { props: PublishedDocumentProps }) => { fetch(request: Request): Promise<Response> } };
}>;

type AstroCloudflareHandler = (
  request: Request,
  environment: Readonly<Record<string, unknown>>,
  context: WorkersExecutionContext & Readonly<{ env: Readonly<Record<string, unknown>> }>,
) => Promise<Response>;

let cachedAstroHandler: Promise<AstroCloudflareHandler> | undefined;
let workerService: Promise<typeof import("./scope.ts")> | undefined;

function loadWorkerService() {
  return workerService ??= Promise.all([import("@sitenera/boot.ts"), import("./workers-publication.ts"), import("./scope.ts")])
    .then(([, , scope]) => scope);
}

function loadAstroCloudflareHandler(): Promise<AstroCloudflareHandler> {
  cachedAstroHandler ??= import("@astrojs/cloudflare/handler").then(
    (module) => (module as unknown as { handle: AstroCloudflareHandler }).handle,
  );
  return cachedAstroHandler;
}

export function createWorkersFetchHandler(customHandler?: AstroCloudflareHandler) {
  return async (
    request: Request,
    environment: Readonly<Record<string, unknown>>,
    ctx?: WorkersExecutionContext,
  ): Promise<Response> =>
    runWithWorkersEnvironment(environment, async () => {
      if (environment.SITENERA_MIGRATION_PAUSED === "true") {
        return new Response("Site maintenance", { status: 503, headers: { "Cache-Control": "no-store", "Retry-After": "120" } });
      }
      if (new URL(request.url).pathname === visitConsentPath) {
        return visitConsentResponse(request, () => workersConsentPlace(request));
      }
      const origin = workersStaticCacheOrigin(environment);
      const canPurge = typeof ctx?.cache?.purge === "function";
      const waitUntil = ctx?.waitUntil?.bind(ctx);
      const campaign = workersStaticCampaignMode(environment);
      const address = staticDocumentRequestAddress(request, campaign !== undefined);
      const returning = environment[workersStaticCacheReturningBinding] === "true";
      const canUseLoopback = canPurge && (returning || campaign === "true") &&
        origin === new URL(request.url).origin && matchesStaticDocumentAddress(environment.CLOUDFLARE_STATIC_BROWSER_CONSENT_URLS, address);
      const cookie = request.headers.get("cookie");
      const hasCookie = cookie !== null;
      const forwardedEncoding = ctx?.props?.publishedDocument;
      if (forwardedEncoding === "br" || forwardedEncoding === "br, gzip" || forwardedEncoding === "gzip" || forwardedEncoding === "identity") {
        if (canUseLoopback && request.method === "GET" && !hasCookie) {
          const headers = new Headers({ "accept-encoding": forwardedEncoding });
          const condition = request.headers.get("if-none-match");
          if (condition !== null) headers.set("if-none-match", condition);
          const normalized = new Request(request.url, { headers });
          const published = await serveStaticDocument(normalized, environment, waitUntil, undefined, true);
          const envelope = published && publishedDocumentEnvelope(published);
          if (envelope) return applyWorkersStaticCachePolicy(normalized, envelope, origin, true, "fill");
          void published?.body?.cancel().catch(() => undefined);
        }
        return new Response(null, { status: 404, headers: { "cache-control": "no-store" } });
      }
      const sample = sampleWorkersStaticRoute(request, environment);
      let staticUnavailable = false;
      if (environment.CLOUDFLARE_STATIC_DOCUMENT_URLS && !readDocumentArchivePreparation(request)) {
        const frontConsent = isWorkersStaticFrontAddress(request, address, environment) && frontCacheConsentVersion(cookie, environment) !== undefined;
        const useLoopback = address !== request.url
          ? !frontConsent && campaign === "true" && (!hasCookie || returning)
          : hasCookie && returning && !frontConsent;
        const encoding = canUseLoopback && useLoopback && ctx?.exports?.default && publishedDocumentEncoding(request);
        const loopbackTarget = encoding && staticDocumentTarget(request, environment.CLOUDFLARE_STATIC_DOCUMENT_URLS, true, address);
        if (encoding && loopbackTarget && workersStaticRouteMayHaveRelease(request, environment, loopbackTarget, waitUntil)) {
          try {
            const binding = ctx?.exports?.default?.({ props: { publishedDocument: encoding } });
            const headers = new Headers({ "accept-encoding": encoding });
            const condition = request.headers.get("if-none-match");
            if (condition && condition.trim() !== "*") headers.set("if-none-match", condition);
            const cached = await binding?.fetch(new Request(loopbackTarget, { headers }));
            const document = cached && returnedPublishedDocument(request, cached);
            if (document) {
              const response = applyWorkersStaticCachePolicy(request, document, origin, false, "visitor");
              return sample?.report(response, "loopback") ?? response;
            }
            void cached?.body?.cancel().catch(() => undefined);
          } catch {}
        }
        const published = await serveStaticDocument(request, environment, waitUntil, undefined, canPurge, address, sample?.noteFallback);
        if (published && published.status !== 503) {
          const response = applyWorkersStaticCachePolicy(request, published, origin, canPurge);
          return sample?.report(response, "published") ?? response;
        }
        staticUnavailable = published?.status === 503;
      }
      await loadWorkerService();
      const handler = customHandler ?? (await loadAstroCloudflareHandler());
      const executionContext = {
        env: environment,
        waitUntil: ctx?.waitUntil ? ctx.waitUntil.bind(ctx) : () => undefined,
        ...(ctx?.passThroughOnException
          ? { passThroughOnException: ctx.passThroughOnException.bind(ctx) }
          : {}),
      };
      const response = await handler(request, environment, executionContext);
      const delivered = applyWorkersStaticCachePolicy(request, staticUnavailable ? staticDocumentFallbackResponse(response) : response, origin, false);
      return sample?.report(delivered, "application") ?? delivered;
    }, ctx?.waitUntil?.bind(ctx), coordinateWorkersCachePurge(environment, ctx?.cache?.purge?.bind(ctx.cache)));
}

export function createWorkersQueueHandler() {
  return async (
    batch: WorkersQueueBatch,
    environment: Readonly<Record<string, unknown>>,
    ctx?: WorkersExecutionContext,
  ) => {
    const purge = coordinateWorkersCachePurge(environment, ctx?.cache?.purge?.bind(ctx.cache));
    const batchPurge = purge && environment.SITENERA_MIGRATION_PAUSED !== "true" && batch.messages.length > 1 &&
      readWorkersQueueConcurrency(environment.QUEUE_WORKERS_CONCURRENCY) !== 1 ? batchWorkersCachePurge(purge) : purge;
    return runWithWorkersEnvironment(environment, async () => {
      if (environment.SITENERA_MIGRATION_PAUSED === "true") {
        for (const message of batch.messages) message.retry();
        return { processed: 0, retried: batch.messages.length, deadLettered: 0 };
      }
      const { readServiceMode, resolveServiceAppContext } = await loadWorkerService();
      const { consumeWorkersQueueBatch } = await import("@sitenera/queue/workers-consumer.ts");
      const app = resolveServiceAppContext({
        environment,
        deployment: "workers",
        mode: readServiceMode(environment),
      });
      return consumeWorkersQueueBatch(batch, app);
    }, ctx?.waitUntil?.bind(ctx), batchPurge);
  };
}

export function createWorkersScheduledHandler() {
  return async (
    controller: WorkersScheduledController,
    environment: Readonly<Record<string, unknown>>,
    ctx?: WorkersExecutionContext,
  ) =>
    runWithWorkersEnvironment(environment, async () => {
      if (environment.SITENERA_MIGRATION_PAUSED === "true") return;
      const { readServiceMode, resolveServiceAppContext } = await loadWorkerService();
      const { runWorkersScheduled } = await import("@sitenera/queue/workers-consumer.ts");
      const app = resolveServiceAppContext({
        environment,
        deployment: "workers",
        mode: readServiceMode(environment),
      });
      return runWorkersScheduled(controller, app, { liveQueueClock: true });
    }, ctx?.waitUntil?.bind(ctx), coordinateWorkersCachePurge(environment, ctx?.cache?.purge?.bind(ctx.cache)));
}

export const fetch = createWorkersFetchHandler();
export const queue = createWorkersQueueHandler();
export const scheduled = createWorkersScheduledHandler();

export const workersBackgroundHandlers = Object.freeze({
  fetch,
  queue,
  scheduled,
});

export default workersBackgroundHandlers;
