import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { isR2Bucket, type R2Bucket, type R2Object } from "@platform/storage/r2-contracts.ts";
import { documentEdgeCacheStatus, ifNoneMatchMatches, warmDocumentCacheHeader } from "@platform/http/cache-control.ts";
import { isCampaignOnlySearch } from "@platform/http/campaign-search.ts";
import { paginationPath, paginationUrl } from "@platform/http/pagination-url.ts";
import { availableDocumentEncoding, type DocumentEncoding } from "@platform/http/document-encoding.ts";
import { scopesAnalyticsVisitorCookie } from "@platform/http/analytics-visitor-cookie.ts";
import { fragmentHeader } from "@platform/theme/fragment.ts";
import { documentVisitorCleanupCookie, refusedScopedVisitorCookie, visitorStateFromBytes, type VisitorCookieState } from "@platform/theme/document-visitor.ts";
import { allowsBrowserConsentDocument, staticArtifactDocumentHeaders, withPublicDocumentCapture } from "@platform/theme/document-capture.ts";
import { configuredStaticAddresses, matchesStaticDocumentAddress, staticDocumentAddress } from "@platform/theme/static-document-address.ts";
import { consentVisitMode, workersConsentPlace } from "./visit-consent.ts";
import { frontCacheConsentVersion, markWorkersStaticCacheResponse, staticWorkersCacheTag, workersStaticCacheOrigin } from "./workers-static-cache.ts";
import { staticOriginMayHaveRelease } from "./static-origin-inventory.ts";

export { staticDocumentAddress, staticDocumentOrigins, staticDocumentUrls } from "@platform/theme/static-document-address.ts";

export const staticDocumentModes = { US: "open", DE: "opt-in", CH: "opt-out" } as const;
export type StaticDocumentMode = typeof staticDocumentModes[keyof typeof staticDocumentModes];
type ArtifactMode = StaticDocumentMode | "shared";
type ArtifactBody = Readonly<{ bytes: Uint8Array<ArrayBuffer>; headers: string; vary: string[] }>;
type BrowserConsentArtifact = ArtifactBody & Readonly<{ ttlSeconds?: number }>;
export type StaticDocumentStore = Pick<R2Bucket, "get" | "head" | "put">;
type Validation = Readonly<{ visitor: VisitorCookieState; vary: string }>;
type Release = Readonly<{
  revision: string;
  artifact: string | null;
  source?: string;
  previous?: string;
  paginationPages?: number;
  edgePurgePending?: true;
  edgePublishPending?: true;
  manual?: true;
  manualBase?: string | null;
  manualTarget?: string | null;
  disabled?: true;
  shared?: true;
  browserConsent?: true;
  browserDocumentFingerprint?: string;
  expiresAt?: number;
  gzip?: readonly ArtifactMode[];
  br?: readonly ArtifactMode[];
  validation?: Partial<Record<ArtifactMode, Validation>>;
}>;
type StoredRelease = Release & Readonly<{ provisionalArtifact?: string }>;
type Snapshot = Readonly<{ release: Release; etag: string; packed?: true; inline?: R2Object }>;
type PackedBrotli = Readonly<{ bytes: Uint8Array<ArrayBuffer>; metadata: Record<string, string> }>;
type MemoizedHead = Readonly<{ snapshot: Snapshot; observedAt: number }>;
type PendingHead = Readonly<{ result: Promise<Snapshot | undefined>; observedAt: number; requestBackup?: () => void }>;
type HeadMemo = { entries: Map<string, MemoizedHead>; pending: Map<string, PendingHead> };
type ActiveCacheFill = { readers: number; superseded: boolean };
type MemoizedBody = { bytes: Uint8Array<ArrayBuffer>; headers: readonly [string, string][]; observedAt: number; storageEtag?: string };
type BodyMemo = {
  entries: Map<string, MemoizedBody>;
  loading: Set<string>;
  pendingReads: Map<string, Promise<MemoizedBody | undefined>>;
  bytes: number;
};
type StaticCache = Pick<Cache, "match" | "put">;
type PendingPointerSampling = Readonly<{ colo: string; rate: number }>;
type StaticReadOptions = Readonly<{
  openCache: () => Promise<StaticCache | undefined>; defer?: Defer; headTtlMs?: number; bodyTtlMs?: number; frontCacheMaxAgeSeconds?: number;
  inlineBrotli?: boolean; packedDocument?: boolean; varyByAccept?: boolean; scopedVisitorCookie?: boolean;
  frontConsentVersion?: number; sharePendingPublicationHead?: boolean; pendingPointerSampling?: PendingPointerSampling;
  noteFallback?: NoteStaticFallback; edgeFirst?: boolean;
}>;
type NoteStaticFallback = (reason: StaticDocumentFallbackReason) => undefined;
export type StaticDocumentFallbackReason =
  | "query" | "request-policy" | "inventory-negative" | "visitor-mode" | "release-policy" | "missing-store"
  | "missing-pointer" | "withdrawn-release" | "expired-release" | "missing-artifact" | "storage-error";
type Defer = (promise: Promise<unknown>) => void;

const id = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const regionalVary = new Set(["cookie", "cf-ipcountry", "cf-region-code", "accept-encoding"]);
const stateHeader = "x-sitenera-static-visitor";
const artifactSizeHeader = "x-sitenera-static-artifact-size";
const releaseStatus = "x-sitenera-static-document";
const edgeFirstExpiry = "x-sitenera-static-edge-expiry";
const edgeFirstEtag = "x-sitenera-static-edge-etag";
const edgeFirstTtlSeconds = 30;
const maxDocumentBytes = 2 * 1024 * 1024;
const maxJsonPointerBytes = 1024;
const packedPrefixBytes = 16;
const packedMetadataLimit = 7_500;
const packedReleaseField = "siteneraRelease";
const documentModes = Object.values(staticDocumentModes);
const headMemos = new WeakMap<StaticDocumentStore, HeadMemo>();
const pendingPublications = new WeakMap<StaticDocumentStore, Set<string>>();
const activeCacheFills = new WeakMap<StaticDocumentStore, Map<string, ActiveCacheFill>>();
const maxMemoizedHeads = 256;
const maxUncachedHeadJoinMs = 1_000;
const pendingPublicationBackupMs = 50;
const bodyMemos = new WeakMap<StaticDocumentStore, BodyMemo>();
const maxMemoizedBodies = 16;
const maxMemoizedBodyBytes = 384 * 1024;
const maxMemoizedTotalBytes = 4 * 1024 * 1024;
const maxBodyRefills = 4;
const sharedRenders = new WeakSet<Response>();
const rejectedRenders = new WeakMap<Response, string>();
const releaseKeys = new Map<string, string>();
const maxReleaseKeys = 256;
export function workersStaticCampaignMode(environment: Readonly<Record<string, unknown>>) {
  const mode = environment.CLOUDFLARE_STATIC_DOCUMENT_CAMPAIGN_URLS;
  if (mode === "true" || mode === "direct") return mode;
}

export function staticDocumentRequestAddress(request: Request, campaign: boolean) {
  if (!campaign || !request.url.includes("?")) return request.url;
  const url = new URL(request.url);
  if (!isCampaignOnlySearch(url.searchParams)) return request.url;
  url.search = "";
  return url.href;
}

export function isWorkersStaticFrontAddress(request: Request, address: string, environment: Readonly<Record<string, unknown>>) {
  if (request.url === address) return true;
  const campaigns = environment.CLOUDFLARE_STATIC_WORKERS_CACHE_CAMPAIGN_URLS;
  return typeof campaigns === "string" && configuredStaticAddresses(campaigns).urls.has(request.url);
}

function staticDocumentTtl(value: unknown, maximum: number) {
  const ttl = typeof value === "string" && /^\d{1,5}$/.test(value.trim()) ? Number(value) : value;
  return typeof ttl === "number" && Number.isInteger(ttl) && ttl > 0 && ttl <= maximum ? ttl : 0;
}

function varyNames(header: string | null) {
  return (header ?? "").split(",").map(value => value.trim().toLowerCase()).filter(Boolean);
}

function documentValidation(visitor: VisitorCookieState, vary: string[]): Validation {
  return { visitor, vary: [...new Set([...vary, "accept-encoding"])].join(", ") };
}

export function staticDocumentConfigured(configured: unknown, url: URL) {
  return matchesStaticDocumentAddress(configured, url.href);
}

function releaseKey(url: URL) {
  const address = url.href;
  const cached = releaseKeys.get(address);
  if (cached) return cached;
  const key = "static-document/v1/" + createHash("sha256").update(address).digest("hex");
  if (releaseKeys.size >= maxReleaseKeys) releaseKeys.delete(releaseKeys.keys().next().value!);
  releaseKeys.set(address, key);
  return key;
}

function validPaginationPages(value: number) {
  return Number.isSafeInteger(value) && value >= 1 && value <= 10_000;
}

function staticPaginationRequest(address: string) {
  const url = URL.parse(address);
  if (!url || url.hash || url.username || url.password) return;
  const base = new URL(url);
  const query = /^\?page=([1-9]\d{0,4})$/.exec(url.search);
  const virtual = url.search ? undefined : paginationPath(url.pathname);
  const page = query ? Number(query[1]) : virtual?.page;
  if (!page || page < 2 || !validPaginationPages(page)) return;
  base.search = "";
  if (virtual) base.pathname = virtual.base;
  return { base, url, page };
}

function staticPaginationKey(base: URL, artifact: string, url: URL) {
  return releaseKey(base) + "/pagination/" + artifact + "/" + createHash("sha256").update(url.href).digest("hex");
}

export async function staticDocumentWorkersCacheTag(url: URL) {
  return staticWorkersCacheTag(releaseKey(url));
}

export function staticDocumentEdgeFirstPurge(environment: Readonly<Record<string, unknown>>, url: URL) {
  const configured = environment.CLOUDFLARE_STATIC_DOCUMENT_EDGE_FIRST_URLS;
  if (!matchesStaticDocumentAddress(configured, url.href) ||
    matchesStaticDocumentAddress(environment.CLOUDFLARE_STATIC_BROWSER_CONSENT_URLS, url.href)) return;
  const token = environment.CLOUDFLARE_CACHE_PURGE_TOKEN;
  const configuredZones = environment.CLOUDFLARE_CACHE_ZONE_IDS;
  if (typeof token !== "string" || !token.trim() || typeof configuredZones !== "string") return;
  const zones = [...new Set(configuredZones.split(",").map(zone => zone.trim()).filter(Boolean))];
  if (!zones.length || zones.some(zone => !/^[a-f0-9]{32}$/i.test(zone))) return;
  return async () => {
    const body = JSON.stringify({ tags: [await staticDocumentWorkersCacheTag(url)] });
    await Promise.all(zones.map(async zone => {
      const response = await fetch(`https://api.cloudflare.com/client/v4/zones/${zone}/purge_cache`, {
        method: "POST", body, headers: { authorization: "Bearer " + token.trim(), "content-type": "application/json" },
        signal: AbortSignal.timeout(8_000),
      });
      const result = await response.json() as { success?: boolean };
      if (!response.ok || result.success !== true) throw new Error("Cloudflare rejected the static HTML cache purge");
    }));
  };
}

export function staticDocumentRouteId(url: URL) {
  return releaseKey(url).slice(-64);
}

function packedDocumentBody(body: ReadableStream<Uint8Array>) {
  let remaining = packedPrefixBytes;
  return body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      const offset = Math.min(remaining, chunk.byteLength);
      remaining -= offset;
      if (chunk.byteLength > offset) controller.enqueue(chunk.subarray(offset));
    },
    flush() {
      if (remaining) throw new Error("Incomplete packed static document");
    },
  }));
}

async function readHead(bucket: StaticDocumentStore, key: string,
  inline?: Readonly<{ metadataOnly?: boolean; storageEtag?: string }>, pointerOnly = false): Promise<Snapshot | undefined> {
  const path = key + "/current";
  const readMetadata = inline?.metadataOnly && bucket.head;
  let object = readMetadata ? await readMetadata.call(bucket, path) : await bucket.get(path, inline?.storageEtag ? {
    onlyIf: { etagDoesNotMatch: inline.storageEtag },
  } : pointerOnly ? { range: { offset: 0, length: maxJsonPointerBytes } } : undefined);
  if (!object) return;
  if (readMetadata && !object.customMetadata?.[packedReleaseField]) {
    object = await bucket.get(path);
    if (!object) return;
    inline = undefined;
  }
  const metadata = object.customMetadata?.[packedReleaseField];
  const body = object.body ?? null;
  const unchanged = inline?.storageEtag !== undefined && object.etag === inline.storageEtag;
  if (!object.etag || (!body && !(metadata && inline && (readMetadata || unchanged))) ||
      (!metadata && (object.size ?? 0) > maxJsonPointerBytes)) {
    void body?.cancel().catch(() => undefined);
    throw new Error("Invalid static document pointer");
  }
  try {
    const release = (metadata ? JSON.parse(metadata) : await new Response(body).json()) as StoredRelease | null;
    if (!release || (release.paginationPages !== undefined && !validPaginationPages(release.paginationPages)) || !id.test(release.revision) || (release.artifact !== null && !id.test(release.artifact)) ||
        (release.previous !== undefined && !id.test(release.previous)) ||
        ((release.manualBase === undefined) !== (release.manualTarget === undefined)) ||
        (release.manualBase !== undefined && (release.manual !== true || (release.manualBase !== null && !id.test(release.manualBase)))) ||
        (release.edgePurgePending !== undefined && (release.edgePurgePending !== true || release.artifact !== null)) ||
        (release.edgePublishPending !== undefined && (release.edgePublishPending !== true ||
          (release.artifact === null && release.provisionalArtifact === undefined))) ||
        (release.shared !== undefined && release.shared !== true) ||
        (release.browserConsent !== undefined && (release.browserConsent !== true || release.shared !== true)) ||
        (release.provisionalArtifact !== undefined && (!id.test(release.provisionalArtifact) ||
          release.artifact !== null || release.expiresAt === undefined)) ||
        (release.expiresAt !== undefined && (!Number.isSafeInteger(release.expiresAt) || release.expiresAt <= 0 ||
          release.provisionalArtifact === undefined || release.browserConsent !== true || release.disabled || release.edgePurgePending)) ||
        [release.gzip, release.br].some(modes => modes !== undefined && (!Array.isArray(modes) ||
          modes.some(mode => release.shared ? mode !== "shared" : mode === "shared" || !documentModes.includes(mode))))) {
      throw new Error("Invalid static document release");
    }
    if (metadata) {
      if (!release.browserConsent || !release.br?.includes("shared") || !release.artifact || release.expiresAt !== undefined) {
        throw new Error("Invalid inline static document release");
      }
      if (inline && (body || readMetadata)) {
        return { release, etag: object.etag, packed: true, inline: {
          key: object.key, body: body && packedDocumentBody(body), customMetadata: object.customMetadata,
          size: object.size === undefined ? undefined : object.size - packedPrefixBytes,
        } };
      }
      void body?.cancel().catch(() => undefined);
      return { release, etag: object.etag, packed: true };
    }
    if (release.provisionalArtifact === undefined) return { release, etag: object.etag };
    const { provisionalArtifact, ...fields } = release;
    return { release: { ...fields, artifact: provisionalArtifact }, etag: object.etag };
  } catch (error) {
    if (metadata) void body?.cancel().catch(() => undefined);
    throw error;
  }
}

function retainedArtifact(release: Release | undefined) {
  return release?.expiresAt === undefined ? release?.artifact ?? undefined : release.previous;
}

function readPendingPublicationHead(read: () => Promise<Snapshot | undefined>, observedAt: number, defer?: Defer, sampling?: PendingPointerSampling) {
  const sampled = sampling && defer && Math.random() < sampling.rate;
  const timing = sampled ? { requests: 1, primaryMs: null as number | null, primaryFailed: false,
    backupStarted: false, winner: null as "primary" | "backup" | null } : undefined;
  const measuredRead = (kind: "primary" | "backup") => {
    const snapshot = read();
    if (!timing) return snapshot;
    const record = (failed: boolean) => {
      if (kind === "primary") {
        timing.primaryMs = Date.now() - observedAt;
        timing.primaryFailed = failed;
      }
      if (!failed) timing.winner ??= kind;
    };
    return snapshot.then(value => {
      record(false);
      return value;
    }, error => {
      record(true);
      throw error;
    });
  };
  const primary = measuredRead("primary");
  const backup = Promise.withResolvers<Snapshot | undefined>();
  const result = Promise.any([primary, backup.promise]);
  if (timing && sampling && defer) {
    const event = (snapshot?: Snapshot) => ({ event: "cms_pending_pointer_read", colo: sampling.colo, sampleRate: sampling.rate,
      pending: snapshot?.release.edgePublishPending === true, backupThresholdMs: pendingPublicationBackupMs,
      elapsedMs: Date.now() - observedAt, ...timing });
    defer(result.then(event, () => event()).then(async fields => {
      await new Promise<void>(resolve => setTimeout(resolve, 0));
      console.info(fields);
    }).catch(() => undefined));
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  let finished = false;
  void primary.then(() => {
    finished = true;
    if (timer !== undefined) clearTimeout(timer);
  }, error => {
    if (timer !== undefined) return;
    finished = true;
    backup.reject(error);
  });
  return {
    result,
    requestBackup() {
      if (timing) timing.requests++;
      if (finished || timer !== undefined) return;
      timer = setTimeout(() => {
        if (timing) timing.backupStarted = true;
        backup.resolve(measuredRead("backup"));
      }, Math.max(0, pendingPublicationBackupMs - (Date.now() - observedAt)));
    },
  };
}

async function readVisitorHead(bucket: StaticDocumentStore, key: string, ttl: number | undefined, defer?: Defer, pendingPublicationOnly = false,
  sampling?: PendingPointerSampling, pointerOnly = false) {
  const startRead = () => readHead(bucket, key, undefined, pointerOnly);
  if (ttl === undefined) return startRead();
  let memo = headMemos.get(bucket);
  if (!memo) {
    memo = { entries: new Map(), pending: new Map() };
    headMemos.set(bucket, memo);
  }
  const observedAt = Date.now();
  const previous = memo.entries.get(key);
  if (previous && observedAt - previous.observedAt < ttl) return previous.snapshot;
  const active = memo.pending.get(key);
  if (active && observedAt - active.observedAt < (ttl || maxUncachedHeadJoinMs)) {
    if (!pendingPublicationOnly) return active.result;
    active.requestBackup?.();
    const snapshot = await active.result;
    return snapshot?.release.edgePublishPending ? snapshot : startRead();
  }
  if (!active && memo.pending.size >= maxMemoizedHeads) return startRead();

  const { entries, pending } = memo;
  const publication = pendingPublicationOnly ? readPendingPublicationHead(startRead, observedAt, defer, sampling) : undefined;
  const read: PendingHead = {
    observedAt,
    requestBackup: publication?.requestBackup,
    result: (publication?.result ?? startRead()).then(snapshot => {
      if (pending.get(key) !== read) return snapshot;
      entries.delete(key);
      if (snapshot?.release.artifact && Date.now() - observedAt < ttl) {
        if (entries.size >= maxMemoizedHeads) entries.delete(entries.keys().next().value!);
        entries.set(key, { snapshot, observedAt });
      }
      return snapshot;
    }).finally(() => {
      if (pending.get(key) === read) pending.delete(key);
    }),
  };
  pending.set(key, read);
  defer?.(read.result.catch(() => undefined));
  return read.result;
}

function forgetVisitorHead(bucket: StaticDocumentStore, key: string) {
  pendingPublications.get(bucket)?.delete(key);
  const memo = headMemos.get(bucket);
  if (memo) {
    memo.entries.delete(key);
    memo.pending.delete(key);
  }
}

function rememberPendingPublication(bucket: StaticDocumentStore, key: string, pending: boolean) {
  let keys = pendingPublications.get(bucket);
  if (!pending) {
    keys?.delete(key);
    return;
  }
  if (!keys) {
    keys = new Set();
    pendingPublications.set(bucket, keys);
  }
  if (keys.has(key)) return;
  if (keys.size >= maxMemoizedHeads) keys.delete(keys.values().next().value!);
  keys.add(key);
}

function beginCacheFill(bucket: StaticDocumentStore, key: string) {
  let fills = activeCacheFills.get(bucket);
  if (!fills) {
    fills = new Map();
    activeCacheFills.set(bucket, fills);
  }
  const fill = fills.get(key) ?? { readers: 0, superseded: false };
  fills.set(key, fill);
  fill.readers++;
  return {
    fill,
    finish() {
      fill.readers--;
      if (!fill.readers && fills.get(key) === fill) fills.delete(key);
    },
  };
}

function memoizedInlineBody(bucket: StaticDocumentStore, key: string, ttl: number) {
  if (!ttl) return;
  const entries = bodyMemos.get(bucket)?.entries;
  if (!entries) return;
  const prefix = key + "/";
  const cutoff = Date.now() - ttl;
  let latest: { path: string; entry: MemoizedBody; storageEtag: string } | undefined;
  for (const [path, entry] of entries) {
    if (entry.storageEtag && entry.observedAt > cutoff && path.startsWith(prefix) &&
        (!latest || entry.observedAt >= latest.entry.observedAt)) {
      latest = { path, entry, storageEtag: entry.storageEtag };
    }
  }
  return latest;
}

function memoBodyResponse(entry: MemoizedBody) {
  return new Response(entry.bytes, { headers: [...entry.headers] });
}

function memoizedVisitorBody(bucket: StaticDocumentStore, key: string, ttl: number, storageEtag?: string) {
  if (!ttl) return;
  const memo = bodyMemos.get(bucket);
  const entry = memo?.entries.get(key);
  if (!memo || !entry) return;
  if (Date.now() - entry.observedAt >= ttl) {
    memo.entries.delete(key);
    memo.bytes -= entry.bytes.byteLength;
    return;
  }
  if (storageEtag) entry.storageEtag = storageEtag;
  return memoBodyResponse(entry);
}

function visitorBodyMemo(bucket: StaticDocumentStore) {
  let memo = bodyMemos.get(bucket);
  if (!memo) {
    memo = { entries: new Map(), loading: new Set(), pendingReads: new Map(), bytes: 0 };
    bodyMemos.set(bucket, memo);
  }
  return memo;
}

async function rememberVisitorBody(bucket: StaticDocumentStore, key: string, response: Response, ttl: number, storageEtag?: string) {
  if (Number(response.headers.get(artifactSizeHeader)) > maxMemoizedBodyBytes) return;
  const memo = visitorBodyMemo(bucket);
  const existing = memo.entries.get(key);
  if (existing) return existing;
  if (memo.loading.size >= maxBodyRefills || memo.loading.has(key)) return;
  const observedAt = Date.now();
  memo.loading.add(key);
  try {
    const bytes = await boundedBody(response.clone(), maxMemoizedBodyBytes);
    if (Date.now() - observedAt >= ttl) return;
    while (memo.entries.size >= maxMemoizedBodies || memo.bytes + bytes.byteLength > maxMemoizedTotalBytes) {
      const [oldKey, oldEntry] = memo.entries.entries().next().value!;
      memo.entries.delete(oldKey);
      memo.bytes -= oldEntry.bytes.byteLength;
    }
    const entry: MemoizedBody = { bytes, headers: [...response.headers], observedAt, storageEtag };
    memo.entries.set(key, entry);
    memo.bytes += bytes.byteLength;
    return entry;
  } finally {
    memo.loading.delete(key);
  }
}

async function readSharedVisitorBody(store: StaticDocumentStore, cachePath: string, ttl: number, defer: Defer,
  read: () => Promise<{ response?: Response; source: DocumentSource }>): Promise<{ response?: Response; source: DocumentSource }> {
  const cached = memoizedVisitorBody(store, cachePath, ttl);
  if (cached) return { response: cached, source: "MEMORY" };
  const { pendingReads } = visitorBodyMemo(store);
  const pending = pendingReads.get(cachePath);
  if (pending) {
    const body = await pending;
    return body ? { response: memoBodyResponse(body), source: "MEMORY" } : read();
  }
  if (pendingReads.size >= maxBodyRefills) return read();
  const shared = Promise.withResolvers<MemoizedBody | undefined>();
  pendingReads.set(cachePath, shared.promise);
  defer(shared.promise.finally(() => pendingReads.delete(cachePath)));
  try {
    const result = await read();
    if (result.response) void rememberVisitorBody(store, cachePath, result.response, ttl).then(shared.resolve, () => shared.resolve(undefined));
    else shared.resolve(undefined);
    return result;
  } catch (error) {
    shared.resolve(undefined);
    throw error;
  }
}

function artifactKey(key: string, artifact: string, mode: ArtifactMode, encoding: DocumentEncoding = "identity") {
  return key + "/" + artifact + "/" + mode + ".html" + (encoding === "identity" ? "" : encoding === "gzip" ? ".gz" : ".br");
}

const artifactCompression = { gzip: 6, br: 8 } as const;
const compressedArtifactEncodings = ["gzip", "br"] as const;

async function writeHead(bucket: StaticDocumentStore, key: string, previous: Snapshot | undefined, release: Release,
  packed?: boolean | PackedBrotli) {
  const onlyIf = previous ? new Headers({ "If-Match": '"' + previous.etag + '"' }) : new Headers({ "If-None-Match": "*" });
  // Older readers fall back to SSR for a null artifact instead of serving a provisional version indefinitely.
  const stored = release.expiresAt === undefined ? release : { ...release, artifact: null, provisionalArtifact: release.artifact };
  const json = JSON.stringify(stored);
  let body: BodyInit = json;
  let customMetadata: Record<string, string> | undefined;
  if (packed && release.browserConsent && release.artifact && release.expiresAt === undefined && release.br?.includes("shared")) {
    const candidate = packed === true ? await readPackedBrotli(bucket, key, release.artifact) : packed;
    const metadata = { ...candidate.metadata, [packedReleaseField]: json };
    if (Buffer.byteLength(JSON.stringify(metadata)) <= packedMetadataLimit) {
      const bytes = new Uint8Array(packedPrefixBytes + candidate.bytes.byteLength);
      crypto.getRandomValues(bytes.subarray(0, packedPrefixBytes));
      bytes.set(candidate.bytes, packedPrefixBytes);
      body = bytes;
      customMetadata = metadata;
    }
  }
  const written = await bucket.put(key + "/current", body, { onlyIf, ...(customMetadata && { customMetadata }) });
  if (written) {
    forgetVisitorHead(bucket, key);
    const fills = activeCacheFills.get(bucket);
    const fill = fills?.get(key);
    if (fill) {
      fill.superseded = true;
      fills?.delete(key);
    }
  }
  return written;
}

async function readPackedBrotli(bucket: StaticDocumentStore, key: string, artifact: string): Promise<PackedBrotli> {
  const object = await bucket.get(artifactKey(key, artifact, "shared", "br"));
  if (!object?.body || !object.customMetadata) throw new Error("Missing shared Brotli artifact");
  return { bytes: await boundedBody(new Response(object.body)), metadata: { ...object.customMetadata } };
}

export function readStaticDocumentRender(url: URL, render: () => Promise<Response>, signal: AbortSignal,
  observe?: (capture: { paginationPages?: number; paginationPage?: number }) => boolean) {
  return withPublicDocumentCapture(url, async capture => {
    const markShared = (response: Response) => {
      if (capture.sharedAcrossVisitors && varyNames(response.headers.get("vary")).every(name => name === "accept-encoding")) sharedRenders.add(response);
      return response;
    };
    const response = await render();
    if (response.status !== 200 || !response.body) return response;
    if (observe && !observe(capture)) {
      await response.body.cancel();
      return new Response(null, { status: 404 });
    }
    if (response.headers.get(documentEdgeCacheStatus) === "HIT") return markShared(response);
    const bytes = await boundedBody(response, maxDocumentBytes, signal);
    if (!capture.ready) {
      const rejection = capture.rejection;
      const fallback = await render();
      rejectedRenders.set(fallback, rejection ?? "the public middleware did not complete a capture");
      return fallback;
    }
    const headers = new Headers(response.headers);
    headers.set(documentEdgeCacheStatus, "HIT");
    return markShared(new Response(bytes.buffer, { status: response.status, statusText: response.statusText, headers }));
  }, false, undefined, !!observe);
}

export function readBrowserConsentDocumentRender(url: URL, render: () => Promise<Response>, signal: AbortSignal, preparedTranslation?: string,
  observe?: (capture: { paginationPages?: number; paginationPage?: number }) => boolean) {
  return withPublicDocumentCapture(url, async capture => {
    const response = await render();
    if (response.status !== 200 || !response.body) {
      await response.body?.cancel();
      return;
    }
    const bytes = await boundedBody(response, maxDocumentBytes, signal);
    if (!capture.ready || (observe && !observe(capture))) return;
    const artifact = await readArtifactBody(response, bytes);
    return { ...artifact, ttlSeconds: capture.ttlSeconds };
  }, true, preparedTranslation, !!observe);
}

async function readArtifactBody(response: Response, captured?: Uint8Array<ArrayBuffer>): Promise<ArtifactBody> {
  const vary = varyNames(response.headers.get("vary"));
  if (response.status !== 200 || (!captured && response.headers.get(documentEdgeCacheStatus) !== "HIT") ||
      !/^text\/html\b/i.test(response.headers.get("content-type") ?? "") ||
      /(?:^|,)\s*no-store\b/i.test(response.headers.get("cache-control") ?? "") ||
      response.headers.has("content-encoding") || vary.some(name => !regionalVary.has(name))) {
    if (!response.bodyUsed) await response.body?.cancel();
    throw new Error(`Static document must be a complete public-cache HTML response (HTTP ${response.status}, ` +
      `cache ${response.headers.get(documentEdgeCacheStatus) ?? "unconfirmed"}, policy ${response.headers.get("cache-control") ?? "unset"}, ` +
      `encoding ${response.headers.get("content-encoding") ?? "identity"}, vary ${vary.join(",") || "none"}, ` +
      `capture ${rejectedRenders.get(response) ?? "none"})`);
  }
  const headers = JSON.stringify(Object.fromEntries(staticArtifactDocumentHeaders.flatMap(name => {
    const value = response.headers.get(name);
    return value === null ? [] : [[name, value]];
  })));
  return { bytes: captured ?? await boundedBody(response), headers, vary };
}

export async function buildStaticDocumentRelease(
  bucket: StaticDocumentStore, url: URL, source: string, current: () => Promise<boolean>,
  render: (country: keyof typeof staticDocumentModes) => Promise<Response>,
  renderBrowserConsent?: () => Promise<BrowserConsentArtifact | undefined>,
  purge?: () => Promise<void>,
  packBrotli = false,
  collection?: { key?: string; pages?: () => number | undefined },
) {
  const key = collection?.key ?? releaseKey(url);
  if (renderBrowserConsent) source += ":browser-consent";
  let previous = await readHead(bucket, key);
  const finishPublish = async (snapshot: Snapshot) => {
    if (purge && snapshot.release.edgePublishPending) {
      await purgeDocumentRelease(bucket, key, snapshot, purge, packedBrotli ?? packBrotli);
    } else if (!packBrotli && snapshot.packed && await current()) {
      await writeHead(bucket, key, snapshot, snapshot.release);
    }
  };
  let packedBrotli: PackedBrotli | undefined;
  const matching = (snapshot: Snapshot) =>
    snapshot.release.source === source && (!collection?.pages || snapshot.release.paginationPages !== undefined || snapshot.release.edgePublishPending === true);
  if (previous && matching(previous)) {
    await finishPublish(previous);
    return;
  }
  if (previous?.release.disabled || !await current()) return;
  const sharedBrowser = await renderBrowserConsent?.();
  const ttlSeconds = sharedBrowser?.ttlSeconds;
  const browserDocumentFingerprint = sharedBrowser && ttlSeconds === undefined
    ? createHash("sha256").update(JSON.stringify([sharedBrowser.headers, sharedBrowser.vary])).update(sharedBrowser.bytes).digest("hex")
    : undefined;
  if (browserDocumentFingerprint && (collection?.pages?.() ?? 1) <= 1 && (previous?.release.paginationPages ?? 1) <= 1 &&
      previous?.release.browserDocumentFingerprint === browserDocumentFingerprint &&
      previous.release.browserConsent && previous.release.artifact && !previous.release.manual && !previous.release.edgePublishPending &&
      !!previous.packed === (packBrotli && previous.release.br?.includes("shared") === true)) {
    if (!await current()) return;
    if (await writeHead(bucket, key, previous, { ...previous.release, source,
      ...(collection?.pages && { paginationPages: collection.pages() ?? 1 }) }, previous.packed)) return;
    previous = await readHead(bucket, key);
    if (previous && matching(previous)) {
      await finishPublish(previous);
      return;
    }
    if (previous?.release.manual) return;
  }
  const { compressDocumentHtml } = await import("@platform/theme/document-compression.ts");
  const artifact = crypto.randomUUID();
  const compressedModes: Record<(typeof compressedArtifactEncodings)[number], ArtifactMode[]> = { gzip: [], br: [] };
  const validation: Partial<Record<ArtifactMode, Validation>> = {};
  const writeArtifact = async (mode: ArtifactMode, { bytes, headers, vary }: ArtifactBody) => {
    const visitor = visitorStateFromBytes(bytes);
    const options = {
      onlyIf: new Headers({ "If-None-Match": "*" }),
      customMetadata: {
        ...(collection?.pages && { paginationPages: String(collection.pages() ?? 1) }),
        headers, visitor: JSON.stringify(visitor), ...(sharedBrowser ? { browserConsent: "1" } : {}),
        ...(ttlSeconds !== undefined ? { provisional: "1" } : {}),
      },
    };
    validation[mode] = documentValidation(visitor, vary);
    if (!await bucket.put(artifactKey(key, artifact, mode), bytes, options)) throw new Error("Static document artifact write was refused");
    await Promise.all(compressedArtifactEncodings.map(async encoding => {
      const compressed = await compressDocumentHtml(bytes, artifactCompression[encoding], encoding);
      if (!compressed) return;
      const encoded = Uint8Array.from(compressed);
      if (!await bucket.put(artifactKey(key, artifact, mode, encoding), encoded, options)) {
        throw new Error(`Static document ${encoding} artifact write was refused`);
      }
      compressedModes[encoding].push(mode);
      if (packBrotli && sharedBrowser && ttlSeconds === undefined && mode === "shared" && encoding === "br") {
        packedBrotli = { bytes: encoded, metadata: options.customMetadata };
      }
    }));
  };
  let candidate: ArtifactBody | undefined;
  let regional = false;
  const matchingModes: StaticDocumentMode[] = [];
  for (const country of sharedBrowser ? [] : Object.keys(staticDocumentModes) as (keyof typeof staticDocumentModes)[]) {
    if (!await current()) return;
    const response = await render(country);
    const body = await readArtifactBody(response);
    const mode = staticDocumentModes[country];
    if (!regional) {
      if (!candidate) {
        candidate = body;
        if (sharedRenders.has(response)) break;
      } else if (body.headers !== candidate.headers || Buffer.compare(body.bytes, candidate.bytes) !== 0) {
        for (const priorMode of matchingModes) await writeArtifact(priorMode, candidate);
        candidate = undefined;
        regional = true;
      }
    }
    if (regional) await writeArtifact(mode, body);
    else matchingModes.push(mode);
  }
  const shared = sharedBrowser ?? candidate;
  if (shared) await writeArtifact("shared", shared);
  for (let attempt = 0; attempt < 3; attempt++) {
    if (!await current()) return;
    const release: Release = {
      revision: artifact, artifact, source, previous: retainedArtifact(previous?.release), validation,
      ...(shared ? { shared: true } : {}), ...(sharedBrowser ? { browserConsent: true } : {}),
      ...(collection?.pages && { paginationPages: collection.pages() ?? 1 }),
      ...(browserDocumentFingerprint ? { browserDocumentFingerprint } : {}),
      ...(purge ? { edgePublishPending: true } : {}),
      ...(ttlSeconds !== undefined ? { expiresAt: Date.now() + ttlSeconds * 1000 } : {}),
      ...(compressedModes.gzip.length ? { gzip: compressedModes.gzip } : {}),
      ...(compressedModes.br.length ? { br: compressedModes.br } : {}),
    };
    const written = await writeHead(bucket, key, previous, release, packedBrotli);
    if (written) {
      if (purge) {
        const next = written.etag ? { release, etag: written.etag } : await readHead(bucket, key);
        if (next?.release.revision === release.revision) await finishPublish(next);
      }
      return artifact;
    }
    previous = await readHead(bucket, key);
    if (previous && matching(previous)) {
      await finishPublish(previous);
      return;
    }
    if (previous?.release.manual) return;
  }
  throw new Error("Static document pointer was repeatedly changed by a concurrent publisher");
}

async function boundedBody(response: Response, limit = maxDocumentBytes, signal?: AbortSignal) {
  signal?.throwIfAborted();
  if (!response.body) throw new Error("Static document response has no body");
  const reader = response.body.getReader();
  const abort = () => { void reader.cancel(signal?.reason).catch(() => undefined); };
  signal?.addEventListener("abort", abort, { once: true });
  const pieces: Uint8Array[] = [];
  let length = 0;
  try {
    for (let next = await reader.read(); !next.done; next = await reader.read()) {
      length += next.value.byteLength;
      if (length > limit) {
        void reader.cancel().catch(() => undefined);
        throw new Error("Static document is too large");
      }
      pieces.push(next.value);
    }
  } finally {
    signal?.removeEventListener("abort", abort);
    reader.releaseLock();
  }
  signal?.throwIfAborted();
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const piece of pieces) {
    bytes.set(piece, offset);
    offset += piece.byteLength;
  }
  return bytes;
}

export async function staticDocumentReleaseStatus(bucket: StaticDocumentStore, url: URL) {
  return (await readHead(bucket, releaseKey(url)))?.release;
}

export async function confirmStaticDocumentPublication(bucket: StaticDocumentStore, url: URL, source: string, browserConsent: boolean) {
  const release = await staticDocumentReleaseStatus(bucket, url);
  if (release?.disabled) return;
  const desired = browserConsent ? source + ":browser-consent" : source;
  if (!release?.artifact || release.source !== desired || release.edgePublishPending || release.edgePurgePending) {
    throw new Error("The requested static document version was not published");
  }
}

type RenderStaticPage = (url: URL, country: keyof typeof staticDocumentModes) => Promise<Response>;

export async function publishStaticCollection(store: StaticDocumentStore, base: URL, version: string,
  current: () => Promise<boolean>, signal: AbortSignal, render: RenderStaticPage,
  options: { browserConsent: boolean; preparedTranslation?: string; purge?: () => Promise<void>; packBrotli?: boolean; page?: number },
) {
  const { browserConsent, preparedTranslation, purge, packBrotli, page } = options;
  const source = version;
  if (page !== undefined) {
    const parent = await staticDocumentReleaseStatus(store, base);
    if (!parent?.artifact || parent.manual || parent.edgePublishPending || parent.expiresAt !== undefined || page > (parent.paginationPages ?? 1) ||
        parent.source !== source + (browserConsent ? ":browser-consent" : "") || !await current()) return;
    const observe = (capture: { paginationPage?: number }) => capture.paginationPage === page;
    const query = paginationUrl(base, page, "query");
    const path = paginationUrl(base, page, "path");
    const read = (url: URL, country: keyof typeof staticDocumentModes) =>
      readStaticDocumentRender(url, () => render(url, country), signal, observe);
    let url = query;
    let first = await read(query, "US");
    if (first.status === 301) {
      const location = first.headers.get("location");
      await first.body?.cancel();
      if (!location || URL.parse(location, query)?.href !== path.href) return;
      url = path;
      first = await read(path, "US");
    }
    if (first.status === 404) {
      await first.body?.cancel();
      return;
    }
    const key = staticPaginationKey(base, parent.artifact, url);
    const renderShared = browserConsent ? async () => {
      const result = await readBrowserConsentDocumentRender(url, () => render(url, "DE"), signal, undefined, observe);
      return result?.ttlSeconds === undefined ? result : undefined;
    } : undefined;
    try {
      await buildStaticDocumentRelease(store, url, source, current,
        country => country === "US" ? Promise.resolve(first) : read(url, country),
        renderShared,
        undefined, false, { key });
    } finally {
      if (!first.bodyUsed) await first.body?.cancel();
    }
    return;
  }
  let paginationPages: number | undefined;
  const observe = (capture: { paginationPages?: number }) => {
    paginationPages = capture.paginationPages;
    return true;
  };
  const artifact = await buildStaticDocumentRelease(store, base, source, current,
    country => readStaticDocumentRender(base, () => render(base, country), signal, observe),
    browserConsent ? () => readBrowserConsentDocumentRender(base, () => render(base, "DE"), signal, preparedTranslation, observe) : undefined,
    purge, packBrotli, { pages: () => paginationPages });
  if (!artifact) await confirmStaticDocumentPublication(store, base, source, browserConsent);
  const active = await staticDocumentReleaseStatus(store, base);
  if (active?.artifact && active.expiresAt === undefined && !active.edgePublishPending &&
      active.source === source + (browserConsent ? ":browser-consent" : "")) return active.paginationPages;
}

async function purgeDocumentRelease(bucket: StaticDocumentStore, key: string, snapshot: Snapshot, purge: () => Promise<void>,
  packed?: boolean | PackedBrotli) {
  await purge();
  await writeHead(bucket, key, snapshot, { ...snapshot.release, edgePurgePending: undefined, edgePublishPending: undefined }, packed);
}

export async function retireObsoleteStaticDocument(bucket: StaticDocumentStore, url: URL, obsolete: () => Promise<boolean>, purge?: () => Promise<void>) {
  await retireDocumentKey(bucket, releaseKey(url), obsolete, purge);
  if (url.search) return;
  const pagination = staticPaginationRequest(url.href);
  if (!pagination) return;
  const parent = await staticDocumentReleaseStatus(bucket, pagination.base);
  if (!parent?.artifact || pagination.page > (parent.paginationPages ?? 1)) return;
  await retireDocumentKey(bucket, staticPaginationKey(pagination.base, parent.artifact, url), obsolete);
  const query = paginationUrl(pagination.base, pagination.page, "query");
  await retireDocumentKey(bucket, staticPaginationKey(pagination.base, parent.artifact, query), obsolete);
}

async function retireDocumentKey(bucket: StaticDocumentStore, key: string, obsolete: () => Promise<boolean>, purge?: () => Promise<void>) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const previous = await readHead(bucket, key);
    if (!previous) return;
    if (!previous.release.artifact) {
      if (previous.release.edgePurgePending && purge && await obsolete()) await purgeDocumentRelease(bucket, key, previous, purge);
      return;
    }
    if (!await obsolete()) return;
    const release: Release = { revision: crypto.randomUUID(), artifact: null, previous: retainedArtifact(previous.release),
      ...(purge ? { edgePurgePending: true } : {}) };
    if (!await writeHead(bucket, key, previous, release)) continue;
    if (purge) {
      const next = await readHead(bucket, key);
      if (next?.release.revision === release.revision && next.release.edgePurgePending) {
        await purgeDocumentRelease(bucket, key, next, purge);
      }
    }
    return;
  }
  throw new Error("Static document pointer was repeatedly changed while retiring an obsolete route");
}

export class StaticDocumentSwitchConflict extends Error {}

export async function switchStaticDocumentRelease(bucket: StaticDocumentStore, url: URL, target: string | null,
  options?: Readonly<{ expectedRevision: string | null; purge?: () => Promise<void>; packBrotli?: boolean }>) {
  const key = releaseKey(url);
  const previous = await readHead(bucket, key);
  if (options && previous?.release.manualBase === options.expectedRevision && previous.release.manualTarget === target) {
    if (options.purge && (previous.release.edgePurgePending || previous.release.edgePublishPending)) {
      await purgeDocumentRelease(bucket, key, previous, options.purge, options.packBrotli);
    }
    return previous.release.revision;
  }
  if (options && (previous?.release.revision ?? null) !== options.expectedRevision) {
    throw new StaticDocumentSwitchConflict("Static document pointer changed before the switch");
  }
  if (target === "resume" && !previous?.release.disabled) throw new Error("Static document delivery is not disabled");
  const artifact = target === "resume" ? previous?.release.previous ?? null : target === "previous" ? previous?.release.previous : target;
  if (artifact === undefined) throw new Error("There is no previous static document artifact");
  let shared = false;
  let browserConsent = false;
  let paginationPages: number | undefined;
  const compressedModes: Record<(typeof compressedArtifactEncodings)[number], ArtifactMode[]> = { gzip: [], br: [] };
  const validation: Partial<Record<ArtifactMode, Validation>> = {};
  if (artifact !== null) {
    if (!id.test(artifact)) throw new Error("Invalid static document artifact identifier");
    const sharedDocument = await bucket.get(artifactKey(key, artifact, "shared"));
    shared = !!sharedDocument;
    browserConsent = sharedDocument?.customMetadata?.browserConsent === "1";
    const modes: readonly ArtifactMode[] = shared ? ["shared"] : documentModes;
    for (const mode of modes) {
      const object = sharedDocument ?? await bucket.get(artifactKey(key, artifact, mode));
      if (!object) throw new Error("Incomplete static document release");
      await object.body?.cancel();
      if (object.customMetadata?.provisional === "1") throw new Error("A provisional static document cannot be restored");
      const pages = Number(object.customMetadata?.paginationPages);
      if (validPaginationPages(pages)) paginationPages = pages;
      const headers = new Headers(JSON.parse(object.customMetadata?.headers ?? "{}"));
      const vary = varyNames(headers.get("vary"));
      if (vary.every(name => regionalVary.has(name))) {
        validation[mode] = documentValidation(readVisitor(object.customMetadata?.visitor ?? null), vary);
      }
      await Promise.all(compressedArtifactEncodings.map(async encoding => {
        const compressed = await bucket.get(artifactKey(key, artifact, mode, encoding));
        if (!compressed) return;
        await compressed.body?.cancel();
        compressedModes[encoding].push(mode);
      }));
    }
  }
  const revision = crypto.randomUUID();
  const retained = retainedArtifact(previous?.release) ?? previous?.release.previous;
  const release: Release = {
    revision, artifact, source: previous?.release.source, previous: retained, manual: true,
    ...(artifact !== null ? { validation, ...(paginationPages !== undefined && { paginationPages }) } : {}),
    ...(shared ? { shared: true as const } : {}),
    ...(browserConsent ? { browserConsent: true as const } : {}),
    ...(compressedModes.gzip.length ? { gzip: compressedModes.gzip } : {}),
    ...(compressedModes.br.length ? { br: compressedModes.br } : {}),
    ...(target === null ? { disabled: true as const } : {}),
    ...(options ? { manualBase: options.expectedRevision, manualTarget: target } : {}),
    ...(options?.purge ? artifact === null ? { edgePurgePending: true } : { edgePublishPending: true } : {}),
  };
  const written = await writeHead(bucket, key, previous, release, options?.packBrotli);
  if (!written) throw new StaticDocumentSwitchConflict("Static document pointer changed during switch");
  if (options?.purge) {
    const next = written.etag ? { release, etag: written.etag } : await readHead(bucket, key);
    if (next?.release.revision === revision) await purgeDocumentRelease(bucket, key, next, options.purge, options.packBrotli);
  }
  return revision;
}

function readVisitor(value: string | null): VisitorCookieState {
  const parts: unknown = value ? JSON.parse(value) : null;
  if (!isVisitorState(parts)) throw new Error("Invalid static visitor metadata");
  return parts;
}

function isVisitorState(parts: unknown): parts is VisitorCookieState {
  return Array.isArray(parts) && parts.length === 4 && typeof parts[0] === "boolean" && typeof parts[1] === "boolean" &&
    typeof parts[2] === "boolean" && Number.isSafeInteger(parts[3]) && parts[3] >= 0;
}

function artifactResponse(object: R2Object, metadataOnly = false) {
  if ((!object.body && !metadataOnly) || !object.customMetadata?.headers) throw new Error("Invalid static document artifact");
  const headers = new Headers(JSON.parse(object.customMetadata.headers));
  if (!/^text\/html\b/i.test(headers.get("content-type") ?? "")) throw new Error("Invalid static document content type");
  headers.delete("set-cookie");
  headers.set(stateHeader, JSON.stringify(readVisitor(object.customMetadata.visitor ?? null)));
  if (object.size !== undefined) headers.set(artifactSizeHeader, String(object.size));
  headers.set("cache-control", object.customMetadata.provisional === "1" ? "public, max-age=300" : "public, max-age=86400");
  return new Response(object.body, { headers });
}

type DocumentSource = "HIT" | "MISS" | "FILE" | "MEMORY";

function visitorHeaders(headers: Headers, request: Request, visitor: VisitorCookieState, etag: string, source: DocumentSource | "VALIDATED",
  browserConsent: boolean, scopedVisitorCookie: boolean) {
  headers.set("cache-control", "private, no-cache");
  headers.set(releaseStatus, source);
  headers.set("etag", etag);
  if (!/(?:^|,)\s*(?:accept-encoding|\*)\s*(?:,|$)/i.test(headers.get("vary") ?? "")) headers.append("vary", "Accept-Encoding");
  const cookie = browserConsent ? undefined : documentVisitorCleanupCookie(request, visitor, true);
  if (cookie) headers.append("set-cookie", cookie);
  const scopedRefusal = !browserConsent && scopedVisitorCookie ? refusedScopedVisitorCookie(request, visitor, true) : undefined;
  if (scopedRefusal) headers.append("set-cookie", scopedRefusal);
  return headers;
}

function notModified(request: Request, etag: string, validation: Validation, source: DocumentSource | "VALIDATED", browserConsent: boolean,
  scopedVisitorCookie: boolean) {
  const headers = visitorHeaders(new Headers({ vary: validation.vary }), request, validation.visitor, etag, source, browserConsent, scopedVisitorCookie);
  return new Response(null, { status: 304, headers });
}

function visitorResponse(request: Request, response: Response, source: DocumentSource, encoding: DocumentEncoding, etag: string, matches: boolean,
  browserConsent: boolean, scopedVisitorCookie: boolean) {
  const headers = new Headers(response.headers);
  const visitor = readVisitor(headers.get(stateHeader));
  headers.delete(stateHeader);
  headers.delete(artifactSizeHeader);
  headers.delete(edgeFirstEtag);
  headers.delete(edgeFirstExpiry);
  if (response.headers.has(edgeFirstEtag)) headers.delete("cache-tag");
  if (matches) {
    void response.body?.cancel().catch(() => undefined);
    return notModified(request, etag, { visitor, vary: headers.get("vary") ?? "" }, source, browserConsent, scopedVisitorCookie);
  }
  visitorHeaders(headers, request, visitor, etag, source, browserConsent, scopedVisitorCookie);
  if (request.method === "HEAD") void response.body?.cancel().catch(() => undefined);
  const options: ResponseInit & { encodeBody?: "manual" } = { headers };
  if (encoding !== "identity") {
    headers.set("content-encoding", encoding);
    options.encodeBody = "manual";
  }
  return new Response(request.method === "HEAD" ? null : response.body, options);
}

function matchesRequest(request: Request, browserConsent = false) {
  if (browserConsent) return allowsBrowserConsentDocument(request);
  const cookie = request.headers.get("cookie")?.trim();
  return (request.method === "GET" || request.method === "HEAD") &&
    !request.headers.has("authorization") && !request.headers.has("range") && !request.headers.has("origin") &&
    !request.headers.has(warmDocumentCacheHeader) && !request.headers.has(fragmentHeader) &&
    (!cookie || /^wu_a=[^;,\s]*$/.test(cookie));
}

export function staticDocumentTarget(request: Request, configured: unknown, browserConsent = false, address = request.url) {
  if (typeof configured !== "string" || !matchesRequest(request, browserConsent)) return;
  const { urls, origins } = configuredStaticAddresses(configured);
  if (urls.has(address)) return staticDocumentAddress(address);
  if (!origins.size) return;
  const accept = request.headers.get("accept");
  if (accept && !/(?:^|,\s*)(?:text\/(?:html|\*)|application\/xhtml\+xml|\*\/\*)(?=\s*[;,]|\s*$)/i.test(accept)) return;
  const url = staticDocumentAddress(address);
  if (url && origins.has(url.origin)) return url;
}

export function staticDocumentFallbackResponse(response: Response) {
  const headers = new Headers(response.headers);
  headers.set("cache-control", "no-store");
  headers.set(releaseStatus, "FALLBACK");
  for (const name of ["cdn-cache-control", "cloudflare-cdn-cache-control", "surrogate-control"]) headers.delete(name);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

export function workersStaticRouteMayHaveRelease(request: Request, environment: Readonly<Record<string, unknown>>, url: URL, defer?: Defer) {
  const configured = environment.CLOUDFLARE_STATIC_DOCUMENT_URLS;
  const bucket = environment.STORAGE;
  if (typeof configured !== "string" || configuredStaticAddresses(configured).urls.has(url.href) || !isR2Bucket(bucket)) return true;
  if (/(?:^|,)\s*no-(?:cache|store)\s*(?:,|$)/i.test(request.headers.get("cache-control") ?? "")) return true;
  return staticOriginMayHaveRelease(bucket, url, defer);
}

export async function serveStaticPagination(request: Request, address: string, configured: unknown,
  browserConfigured: unknown, store: StaticDocumentStore | undefined,
  visitorMode: () => Promise<StaticDocumentMode | undefined>, cache?: StaticReadOptions,
  mayHaveRelease?: (base: URL) => boolean,
) {
  const route = staticPaginationRequest(address);
  if (!route || !store) return;
  const browserConsent = matchesStaticDocumentAddress(browserConfigured, route.base.href);
  if (!staticDocumentTarget(request, configured, browserConsent, route.base.href) || mayHaveRelease?.(route.base) === false) return;
  try {
    const parent = (await readVisitorHead(store, releaseKey(route.base), cache?.headTtlMs, cache?.defer))?.release;
    if (!parent?.artifact || parent.edgePublishPending || parent.expiresAt !== undefined ||
        route.page > (parent.paginationPages ?? 1)) return;
    return serveDocumentRelease(request, route.url, store, visitorMode, cache, browserConsent,
      staticPaginationKey(route.base, parent.artifact, route.url));
  } catch {
    return;
  }
}

export async function serveStaticDocument(
  request: Request, environment: Readonly<Record<string, unknown>>, defer?: Defer,
  openCache: () => Promise<StaticCache | undefined> = async () => globalThis.caches?.open("sitenera-static-document-v1"),
  canPurge = false,
  address = staticDocumentRequestAddress(request, workersStaticCampaignMode(environment) !== undefined),
  noteFallback?: NoteStaticFallback,
) {
  const configured = environment.CLOUDFLARE_STATIC_DOCUMENT_URLS;
  if (typeof configured !== "string") return;
  const browserConsent = matchesStaticDocumentAddress(environment.CLOUDFLARE_STATIC_BROWSER_CONSENT_URLS, address);
  const url = staticDocumentTarget(request, configured, browserConsent, address);
  const place = workersConsentPlace(request);
  const bucket = environment.STORAGE;
  const store = isR2Bucket(bucket) ? bucket : undefined;
  const mode = async () => place.country ? consentVisitMode(place.country, place.eu, place.region) : undefined;
  const bypass = /(?:^|,)\s*no-(?:cache|store)\s*(?:,|$)/i.test(request.headers.get("cache-control") ?? "");
  const pagination = () => serveStaticPagination(request, address, configured, environment.CLOUDFLARE_STATIC_BROWSER_CONSENT_URLS,
    store, mode, { openCache, defer,
      headTtlMs: bypass ? undefined : staticDocumentTtl(environment.CLOUDFLARE_STATIC_DOCUMENT_HEAD_TTL_MS, 5_000),
      bodyTtlMs: bypass ? 0 : staticDocumentTtl(environment.CLOUDFLARE_STATIC_DOCUMENT_BODY_TTL_MS, 30_000),
      scopedVisitorCookie: scopesAnalyticsVisitorCookie(environment, new URL(address).hostname) },
    base => workersStaticRouteMayHaveRelease(request, environment, base, defer));
  if (!url) return (await pagination()) ?? noteFallback?.(new URL(address).search ? "query" : "request-policy");
  if (!place.country && !browserConsent) return (await pagination()) ?? noteFallback?.("visitor-mode");
  if (!workersStaticRouteMayHaveRelease(request, environment, url, defer)) return (await pagination()) ?? noteFallback?.("inventory-negative");
  const workersCachePilot = browserConsent && canPurge && workersStaticCacheOrigin(environment) === url.origin;
  const edgeFirstEnabled = !browserConsent && !!staticDocumentEdgeFirstPurge(environment, url);
  const edgeFirst = edgeFirstEnabled && !!defer && !bypass && request.method === "GET" &&
    !request.headers.has("pragma") && ![...request.headers.keys()].some(name => name.startsWith("if-"));
  const frontConsentVersion = workersCachePilot && !bypass && request.method === "GET" && isWorkersStaticFrontAddress(request, url.href, environment)
    ? frontCacheConsentVersion(request.headers.get("cookie"), environment) : undefined;
  const frontCache = frontConsentVersion !== undefined;
  const frontCacheMaxAgeSeconds = frontCache
    ? staticDocumentTtl(environment.CLOUDFLARE_STATIC_WORKERS_CACHE_TTL_SECONDS, 86_400) || 15 : undefined;
  const varyByAccept = frontCache && !configuredStaticAddresses(configured).urls.has(address);
  const shareActiveHead = !!defer && request.method === "GET" && !request.headers.has("cache-control") &&
    !request.headers.has("pragma") && ![...request.headers.keys()].some(name => name.startsWith("if-"));
  const headTtlMs = bypass || edgeFirstEnabled ? undefined : workersCachePilot ? (shareActiveHead && !frontCache ? 0 : undefined) :
    staticDocumentTtl(environment.CLOUDFLARE_STATIC_DOCUMENT_HEAD_TTL_MS, 5_000);
  const bodyTtlMs = bypass ? 0 : staticDocumentTtl(environment.CLOUDFLARE_STATIC_DOCUMENT_BODY_TTL_MS, 30_000);
  const cf = (request as Request & { cf?: { clientAcceptEncoding?: string | null; colo?: string } }).cf;
  const acceptEncoding = cf?.clientAcceptEncoding ?? request.headers.get("accept-encoding");
  const packedDocument = workersCachePilot && environment.CLOUDFLARE_STATIC_DOCUMENT_INLINE_BROTLI === "true";
  const inlineBrotli = packedDocument && availableDocumentEncoding(acceptEncoding, true, true) === "br";
  const scopedVisitorCookie = scopesAnalyticsVisitorCookie(environment, url.hostname);
  const sampleRate = environment.CLOUDFLARE_STATIC_PENDING_POINTER_SAMPLE_RATE;
  const rate = typeof sampleRate === "string" && sampleRate ? Number(sampleRate) : 0;
  const pendingPointerSampling = frontCache && shareActiveHead && rate > 0 && rate <= 1 && cf?.colo && /^[A-Z]{3}$/.test(cf.colo)
    ? { colo: cf.colo, rate } : undefined;
  return (await serveDocumentRelease(request, url, store, mode,
    { openCache, defer, headTtlMs, bodyTtlMs, frontCacheMaxAgeSeconds, inlineBrotli, packedDocument, varyByAccept, scopedVisitorCookie, frontConsentVersion,
      sharePendingPublicationHead: frontCache && shareActiveHead, pendingPointerSampling, noteFallback, edgeFirst }, browserConsent)) ?? await pagination();
}

export async function serveDocumentRelease(request: Request, url: URL, store: StaticDocumentStore | undefined,
  visitorMode: () => Promise<StaticDocumentMode | undefined>, cache?: StaticReadOptions, allowBrowserConsent = false, storageKey?: string) {
  const noteFallback = cache?.noteFallback;
  const unavailable = () => new Response("Published document unavailable", { status: 503, headers: { "cache-control": "no-store" } });
  if (!store) {
    noteFallback?.("missing-store");
    return unavailable();
  }
  const key = storageKey ?? releaseKey(url);
  const maxAge = cache?.frontCacheMaxAgeSeconds;
  const cacheExpiresAt = maxAge === undefined ? undefined : Date.now() + maxAge * 1000;
  const cacheFill = cacheExpiresAt === undefined ? undefined : beginCacheFill(store, key);
  let inline: R2Object | undefined;
  try {
    const cf = (request as Request & { cf?: { clientAcceptEncoding?: string | null } }).cf;
    const acceptEncoding = cf?.clientAcceptEncoding ?? request.headers.get("accept-encoding");
    const scopedVisitorCookie = cache?.scopedVisitorCookie === true;
    const edgeMode = cache?.edgeFirst ? await visitorMode() : undefined;
    const edgeEncoding = edgeMode && availableDocumentEncoding(acceptEncoding, true, true);
    const edgeExpiresAt = Date.now() + edgeFirstTtlSeconds * 1000;
    const edgeFirstCache = edgeEncoding ? await cache?.openCache().catch(() => undefined) : undefined;
    const edgeFirstKey = edgeFirstCache && new Request(new URL(`/_/${key}/active-v1/${edgeMode}/${edgeEncoding}`, url));
    if (edgeFirstCache && edgeFirstKey && edgeEncoding) {
      const cached = await edgeFirstCache.match(edgeFirstKey).catch(() => undefined);
      if (cached) {
        const etag = cached.headers.get(edgeFirstEtag);
        if (etag && Number(cached.headers.get(edgeFirstExpiry)) > Date.now()) {
          const response = visitorResponse(request, cached, "HIT", edgeEncoding, etag, false, false, scopedVisitorCookie);
          response.headers.set("x-sitenera-static-edge-cache", "HIT");
          return response;
        }
        void cached.body?.cancel().catch(() => undefined);
      }
    }
    const condition = request.headers.get("if-none-match");
    const bodyTtl = cache?.bodyTtlMs ?? 0;
    const cachedInline = cache?.inlineBrotli ? memoizedInlineBody(store, key, bodyTtl) : undefined;
    const metadataOnly = !!(cache?.packedDocument && store.head &&
      (request.method === "HEAD" || (condition && !cachedInline)));
    const pendingPublicationOnly = cache?.sharePendingPublicationHead && pendingPublications.get(store)?.has(key);
    const head = cache?.inlineBrotli || metadataOnly ? await readHead(store, key, { metadataOnly, storageEtag: cachedInline?.storageEtag }) :
      await readVisitorHead(store, key, pendingPublicationOnly ? 0 : cache?.headTtlMs, cache?.defer, pendingPublicationOnly,
        cache?.pendingPointerSampling, cache?.packedDocument);
    if (cacheExpiresAt !== undefined && cache?.defer && !cache.inlineBrotli) rememberPendingPublication(store, key, head?.release.edgePublishPending === true);
    inline = head?.inline;
    if (!head) return noteFallback?.("missing-pointer");
    if (head.release.artifact === null) return noteFallback?.("withdrawn-release");
    const expiresAt = head.release.expiresAt;
    if (expiresAt !== undefined && Date.now() >= expiresAt) return noteFallback?.("expired-release");
    const browserConsent = head.release.browserConsent === true;
    if (browserConsent ? !allowBrowserConsent : !matchesRequest(request)) return noteFallback?.("release-policy");
    const mode = head.release.shared ? "shared" : edgeMode ?? await visitorMode();
    if (!mode) return noteFallback?.("visitor-mode");
    const encoding = availableDocumentEncoding(acceptEncoding, head.release.gzip?.includes(mode) === true, head.release.br?.includes(mode) === true);
    if (!encoding) return new Response(null, { status: 406, headers: { vary: "Accept-Encoding", "cache-control": "no-store" } });
    const etag = 'W/"' + head.release.artifact + '-' + mode + '-' + encoding + '"';
    const ifMatch = request.headers.get("if-match");
    if (ifMatch !== null && ifMatch.trim() !== "*") return new Response(null, { status: 412, headers: { "cache-control": "no-store" } });
    const matches = ifNoneMatchMatches(condition, etag);
    const validation = head.release.validation?.[mode];
    const shared = browserConsent && expiresAt === undefined && !head.release.edgePublishPending &&
      (!cache?.frontConsentVersion || validation?.visitor[3] === cache.frontConsentVersion);
    const withCacheTag = (response: Response) => {
      if (shared && cacheExpiresAt !== undefined && !cacheFill?.fill.superseded && (response.status !== 304 || condition?.trim() !== "*")) {
        markWorkersStaticCacheResponse(response.headers, key, cache?.varyByAccept === true, cacheExpiresAt);
      }
      return response;
    };
    if (matches && validation && isVisitorState(validation.visitor) && typeof validation.vary === "string") {
      return withCacheTag(notModified(request, etag, validation, "VALIDATED", browserConsent, scopedVisitorCookie));
    }
    const cachePath = artifactKey(key, head.release.revision, mode, encoding);
    const reply = (response: Response, source: DocumentSource) => {
      if (expiresAt !== undefined && Date.now() >= expiresAt) {
        void response.body?.cancel().catch(() => undefined);
        return noteFallback?.("expired-release");
      }
      if (cache?.defer && edgeFirstCache && edgeFirstKey && edgeEncoding === encoding && !browserConsent && expiresAt === undefined &&
          !head.release.edgePublishPending && Date.now() < edgeExpiresAt) {
        const copy = response.clone();
        const headers = new Headers(copy.headers);
        headers.set("cache-control", `public, max-age=${Math.ceil((edgeExpiresAt - Date.now()) / 1000)}`);
        headers.set("cache-tag", staticWorkersCacheTag(key));
        headers.set(edgeFirstEtag, etag);
        headers.set(edgeFirstExpiry, String(edgeExpiresAt));
        const write = edgeFirstCache.put(edgeFirstKey, new Response(copy.body, { headers })).catch(() => undefined);
        cache.defer(write);
      }
      return withCacheTag(visitorResponse(request, response, source, encoding, etag, matches, browserConsent, scopedVisitorCookie));
    };
    if (cachedInline && head.packed && cachedInline.storageEtag === head.etag && cachedInline.path === cachePath) {
      return reply(memoBodyResponse(cachedInline.entry), "MEMORY");
    }
    const memoized = memoizedVisitorBody(store, cachePath, bodyTtl, inline?.body && encoding === "br" ? head.etag : undefined);
    if (memoized) return reply(memoized, "MEMORY");
    const fillMemory = bodyTtl > 0 && request.method === "GET" && !matches && (async (response: Response, storageEtag?: string) => {
      const fill = rememberVisitorBody(store, cachePath, response, bodyTtl, storageEtag).catch(() => undefined);
      if (cache?.defer) cache.defer(fill);
      else await fill;
    });
    const headRequest = request.method === "HEAD";
    if (inline && browserConsent && mode === "shared" && (headRequest || (inline.body && encoding === "br"))) {
      const response = artifactResponse(inline, headRequest);
      inline = undefined;
      if (fillMemory) await fillMemory(response, head.etag);
      return reply(response, "MISS");
    }
    const artifact = artifactKey(key, head.release.artifact, mode, encoding);
    const read = async (): Promise<{ response?: Response; source: DocumentSource }> => {
      const edge = await cache?.openCache().catch(() => undefined);
      const cacheKey = edge && new Request(new URL("/_/" + cachePath, url));
      const cached = edge && cacheKey && await edge.match(cacheKey).catch(() => undefined);
      if (cached) return { response: cached, source: "HIT" };
      const source = cache ? "MISS" : "FILE";
      if (headRequest && store.head) {
        const metadata = await store.head(artifact);
        return { response: metadata ? artifactResponse({ ...metadata, body: null }, true) : undefined, source };
      }
      const object = await store.get(artifact);
      if (!object) return { source };
      const response = artifactResponse(object);
      if (edge && cacheKey && request.method === "GET" && !matches) {
        const write = edge.put(cacheKey, response.clone()).catch(() => undefined);
        if (cache?.defer) cache.defer(write);
        else await write;
      }
      return { response, source };
    };
    const coalesce = encoding !== "identity" && !headRequest && !matches && bodyTtl > 0 && cache?.defer;
    const { response, source } = coalesce ? await readSharedVisitorBody(store, cachePath, bodyTtl, coalesce, read) : await read();
    if (!response) {
      forgetVisitorHead(store, key);
      noteFallback?.("missing-artifact");
      return unavailable();
    }
    if (!coalesce && fillMemory) await fillMemory(response);
    return reply(response, source);
  } catch {
    forgetVisitorHead(store, key);
    noteFallback?.("storage-error");
    return unavailable();
  } finally {
    cacheFill?.finish();
    void inline?.body?.cancel().catch(() => undefined);
  }
}
