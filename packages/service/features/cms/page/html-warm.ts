import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import type { Cache } from "@platform/cache/contracts.ts";
import { documentGenerationKey, entryDocumentGenerationKey, htmlDocumentGenerationKey, htmlDocumentPathGenerationKey, localeRoutingCacheGenerationKey, pageDocumentPathGenerationKey, translationLocaleGenerationKey, warmDocumentCacheHeader } from "@platform/http/cache-control.ts";
import type { JobPublisher } from "../../../common/queue/model/contracts.ts";
import type { ServiceConfiguration } from "../../../common/app/context.ts";
import type { JobDefinition } from "../../../common/queue/service.ts";
import { RetryableBackgroundError } from "../../../common/queue/error.ts";
import { pageSnapshotVersionKeys } from "./snapshot.ts";

import { archiveHomepagePayloadJob, flushPageHtmlPublicationJob, flushSiteHtmlPublicationJob, staticInventoryShards, warmPageHtmlJob, type Target, type WarmPayload } from "./html-jobs.ts";

export { archiveHomepagePayloadJob, flushPageHtmlPublicationJob, flushSiteHtmlPublicationJob, warmPageHtmlJob };

type PageHtmlWork = Target & Partial<Pick<WarmPayload, "version" | "preparedTranslation" | "pagination">>;

const pagePublicationWindowMs = 5_000;
const sitePublicationWindowMs = 10_000;
const publicationVersionBatchSize = 24;
export const siteHtmlPublicationBatchSize = 72;
const collectionPublicationRevision = "pagination-v1";

export function pageHtmlWarmAddress(value: string, allowedOrigins: readonly string[]) {
  const url = new URL(value);
  return allowedOrigins.includes(url.origin) && !url.username && !url.password && !url.search && !url.hash &&
    !url.pathname.startsWith("/_") && value.length <= 2048 &&
    pageDocumentPathGenerationKey(url.hostname, url.pathname) && htmlDocumentPathGenerationKey(url.hostname, url.pathname) ? url : undefined;
}

function digest(value: unknown) {
  return bytesToHex(sha256(new TextEncoder().encode(JSON.stringify(value))));
}

function warmVersionKeys(url: URL, locale: string) {
  const path = pageDocumentPathGenerationKey(url.hostname, url.pathname);
  const htmlPath = htmlDocumentPathGenerationKey(url.hostname, url.pathname);
  if (!path || !htmlPath) return;
  return [
    documentGenerationKey, entryDocumentGenerationKey, htmlDocumentGenerationKey, localeRoutingCacheGenerationKey,
    path, htmlPath, translationLocaleGenerationKey(locale),
  ];
}

async function warmVersion(cache: Cache, url: URL, locale: string) {
  const keys = warmVersionKeys(url, locale);
  return keys && digest(await cache.getMany(keys));
}

export async function enqueuePageHtmlWarm(cache: Cache, openQueue: () => Promise<JobPublisher>, targets: readonly Target[], allowedOrigins: readonly string[] = [],
  preparedTranslation?: string) {
  await enqueueWarmTargets(cache, openQueue, targets, allowedOrigins, warmPageHtmlJob, warmVersionKeys, undefined, preparedTranslation);
}

export async function enqueuePageHtmlPagination(queue: JobPublisher, target: Target, version: string, page: number, last: number) {
  if (page > last) return;
  const payload = { url: target.url, locale: target.locale, version, pagination: { page, last } };
  const fingerprint = digest(payload);
  await queue.enqueue({ job: warmPageHtmlJob, payload, idempotencyKey: fingerprint, intentFingerprint: fingerprint });
}

export async function enqueuePageHtmlPublication(openQueue: () => Promise<JobPublisher>, targets: readonly Target[], allowedOrigins: readonly string[], generation?: string) {
  const windowEnd = publicationWindowEnd(pagePublicationWindowMs);
  for (const target of targets) {
    if (!pageHtmlWarmAddress(target.url, allowedOrigins)) continue;
    const intentFingerprint = digest([target.url, target.locale]);
    await (await openQueue()).enqueue({
      job: flushPageHtmlPublicationJob, payload: generation ? { ...target, generation } : target,
      runAt: new Date(windowEnd).toISOString(), intentFingerprint,
      idempotencyKey: digest(generation ? [intentFingerprint, windowEnd, generation] : [intentFingerprint, windowEnd]),
    });
  }
}

export async function enqueueSiteHtmlPublication(queue: JobPublisher, moduleId?: string, inventoryVersion?: number) {
  if (inventoryVersion !== undefined) {
    const inputs = Array.from({ length: staticInventoryShards }, (_, shard) => {
      const fingerprint = digest(["static-inventory", inventoryVersion, shard, collectionPublicationRevision]);
      return { job: flushSiteHtmlPublicationJob, payload: { shard }, intentFingerprint: fingerprint, idempotencyKey: fingerprint };
    });
    if (queue.enqueueBatch) await queue.enqueueBatch(inputs);
    else for (const input of inputs) await queue.enqueue(input);
    return;
  }
  const windowEnd = publicationWindowEnd(sitePublicationWindowMs);
  const intentFingerprint = digest(moduleId ? ["configured-static-pages", moduleId] : "configured-static-pages");
  await queue.enqueue({
    job: flushSiteHtmlPublicationJob, payload: moduleId ? { moduleId } : {}, intentFingerprint,
    runAt: new Date(windowEnd).toISOString(), idempotencyKey: digest([intentFingerprint, windowEnd]),
  });
}

export function staticInventoryShard(url: string) {
  return Number.parseInt(digest(url).slice(0, 8), 16) % staticInventoryShards;
}

export async function continueSiteHtmlPublication(queue: JobPublisher, parentJobId: string, afterUrl: string, moduleId?: string, shard?: number) {
  const intentFingerprint = digest([parentJobId, afterUrl, moduleId ?? null]);
  await queue.enqueue({ job: flushSiteHtmlPublicationJob, payload: { afterUrl, ...(moduleId ? { moduleId } : {}), ...(shard === undefined ? {} : { shard }) },
    parentJobId, idempotencyKey: intentFingerprint, intentFingerprint });
}

function publicationWindowEnd(windowMs: number) {
  return (Math.floor(Date.now() / windowMs) + 1) * windowMs;
}

function isHomepage(url: URL, locale: string) {
  return url.pathname === "/" || url.pathname === `/${locale.toLowerCase()}`;
}

function homepageVersionKeys(url: URL, locale: string) {
  if (!isHomepage(url, locale)) return;
  return pageSnapshotVersionKeys(url.hostname, url.pathname, locale);
}

export async function enqueueHomepagePayloadArchive(cache: Cache, openQueue: () => Promise<JobPublisher>, targets: readonly Target[], allowedOrigins: readonly string[]) {
  const window = Math.floor(Date.now() / (6 * 3600_000));
  await enqueueWarmTargets(cache, openQueue, targets, allowedOrigins, archiveHomepagePayloadJob, homepageVersionKeys, window);
}

export async function runHomepagePayloadArchive(cache: Cache, work: WarmPayload, allowedOrigins: readonly string[], archive: (target: Target) => Promise<void>) {
  const url = pageHtmlWarmAddress(work.url, allowedOrigins);
  const keys = url && homepageVersionKeys(url, work.locale);
  if (keys && work.version === digest(await cache.getMany(keys))) await archive(work);
}

async function enqueueWarmTargets(cache: Cache, openQueue: () => Promise<JobPublisher>, targets: readonly Target[], allowedOrigins: readonly string[],
  job: JobDefinition<WarmPayload>, versionKeys: (url: URL, locale: string) => readonly string[] | undefined, window?: number,
  preparedTranslation?: string) {
  for (let offset = 0; offset < targets.length; offset += publicationVersionBatchSize) {
    const batch = targets.slice(offset, offset + publicationVersionBatchSize).flatMap(target => {
      const url = pageHtmlWarmAddress(target.url, allowedOrigins);
      const keys = url && versionKeys(url, target.locale);
      return keys ? [{ target, keys, prepared: preparedTranslation && isHomepage(url, target.locale) ? preparedTranslation : undefined }] : [];
    });
    if (!batch.length) continue;
    const keys = [...new Set(batch.flatMap(item => item.keys))];
    const values = await cache.getMany(keys);
    const versions = new Map(keys.map((key, index) => [key, values[index] ?? null]));
    const queue = await openQueue();
    const inputs = batch.map(({ target, keys, prepared }) => {
      const version = digest(keys.map(key => versions.get(key) ?? null));
      const work = { ...target, version };
      const fingerprint = digest(work);
      return { job, payload: prepared ? { ...work, preparedTranslation: prepared } : work,
        idempotencyKey: window === undefined ? digest([fingerprint, collectionPublicationRevision]) : digest([fingerprint, window]), intentFingerprint: fingerprint };
    });
    if (queue.enqueueBatch) await queue.enqueueBatch(inputs);
    else for (const input of inputs) await queue.enqueue(input);
  }
}

export async function runPageHtmlWarm(cache: Cache, work: PageHtmlWork, allowedOrigins: readonly string[], signal: AbortSignal,
  request: typeof fetch = fetch, homepageWarmRequests?: ServiceConfiguration["homepageWarmRequests"],
  publish?: ServiceConfiguration["publishWarmedDocument"], pageWarmRequests?: ServiceConfiguration["pageWarmRequests"]) {
  const url = pageHtmlWarmAddress(work.url, allowedOrigins);
  if (!url) return;
  const keys = warmVersionKeys(url, work.locale);
  if (!keys) return;
  const versions = await cache.getMany(keys);
  if (work.generation) {
    const path = pageDocumentPathGenerationKey(url.hostname, url.pathname);
    const visible = path === undefined ? null : versions[keys.indexOf(path)];
    if (visible !== work.generation) {
      const writtenAt = (value: string | null | undefined) => Number(value?.match(/^(\d{13}):/)?.[1]);
      if (writtenAt(visible) > writtenAt(work.generation)) return;
      throw new RetryableBackgroundError("The saved page generation is not yet visible to the publisher", {
        retryAt: new Date(Date.now() + 15_000).toISOString(),
      });
    }
  }
  const version = digest(versions);
  if (work.version !== undefined && work.version !== version) return "superseded";
  const current = async () => version === await warmVersion(cache, url, work.locale);
  if (work.pagination) {
    if (work.pagination.page <= work.pagination.last) {
      await publish?.(url, version, current, AbortSignal.any([signal, AbortSignal.timeout(90_000)]), undefined, work.pagination.page);
    }
    return;
  }
  const requests = await pageWarmRequests?.(url) ?? (isHomepage(url, work.locale) ? await homepageWarmRequests?.(url) : undefined);
  const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(requests?.length === 0 ? 90_000 : 20_000)]);
  const hit = (response: Response) => response.status === 204 && response.headers.get(warmDocumentCacheHeader) === "hit";
  for (const [index, send] of (requests ?? [request]).entries()) {
    requestSignal.throwIfAborted();
    if (index > 0 && !await current()) return;
    const read = (mode: "1" | "probe") => send(url, {
      redirect: "manual", credentials: "omit", signal: requestSignal,
      headers: { [warmDocumentCacheHeader]: mode, accept: "text/html", "cache-control": "no-cache" },
    });
    const response = await read("1");
    if (hit(response)) continue;
    if (response.status !== 200 || !/^text\/html\b/i.test(response.headers.get("content-type") ?? "")) {
      await response.body?.cancel();
      throw new Error(`Page HTML warm request returned ${response.status}`);
    }
    await response.body?.pipeTo(new WritableStream(), { signal: requestSignal });
    if (!await current()) return;
    const verified = await read("probe");
    await verified.body?.cancel();
    if (!hit(verified)) throw new Error("Page HTML was not available in the document cache");
  }
  const last = await publish?.(url, version, current, requestSignal, work.preparedTranslation);
  if (typeof last === "number" && Number.isSafeInteger(last) && last > 1 && last <= 10_000) return { version, last };
}
