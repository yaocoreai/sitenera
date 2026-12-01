import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import type { Cache, VersionedSnapshotValues } from "@platform/cache/contracts.ts";
import { waitForCacheLeaseRelease } from "@platform/cache/lease.ts";
import { documentGenerationKey, localeRoutingCacheGenerationKey, pageDocumentPathGenerationKey, translationLocaleGenerationKey } from "@platform/http/cache-control.ts";
import { log } from "@platform/log/index.ts";
import { readWorkersRequestWaitUntil } from "@platform/service/host.ts";
import type { PublicPagePayload } from "./service.ts";

type Page = Extract<PublicPagePayload, { kind: "page" }>;
type Snapshot = Omit<Page, "consentVisit">;
type BuildResult = PublicPagePayload | Snapshot;
type TemporarySnapshot = Readonly<{ page: Snapshot; expiresAt: number }>;
type SnapshotAddress = { host: string; path: string; locale: string; themeId: string; storageBase?: string };
type SnapshotBatch = VersionedSnapshotValues & { addressDigest: string };
export const pageSnapshotArchivePrefix = "public-page-snapshot:archive:";
const maximumSnapshotBytes = 1024 * 1024;
const textEncoder = new TextEncoder();
const temporarySnapshotTtl = 60;
const snapshotBuildLeaseMs = 5_000;
type BuildFlight = { page: Promise<BuildResult>; publication: { pending?: Promise<void> } };
const builds = new WeakMap<Cache, Map<string, BuildFlight>>();
const candidatePages = new WeakMap<object, { key: string; page: Snapshot }>();

export async function readCandidatePageSnapshot(candidate: object, key: string, load: () => Promise<PublicPagePayload>): Promise<BuildResult> {
  const saved = candidatePages.get(candidate);
  if (saved?.key === key) return structuredClone(saved.page);
  const page = await load();
  if (page.kind === "page" && page.cache === "public" && page.translationComplete) {
    const { consentVisit: _visit, ...snapshot } = page;
    candidatePages.set(candidate, { key, page: structuredClone(snapshot) });
  }
  return page;
}

export function pageSnapshotVersionKeys(host: string, path: string, locale: string) {
  const pathGeneration = pageDocumentPathGenerationKey(host, path);
  return pathGeneration ? [documentGenerationKey, localeRoutingCacheGenerationKey, pathGeneration, translationLocaleGenerationKey(locale)] : undefined;
}

export async function readPageSnapshotBatch(cache: Cache, address: SnapshotAddress, keys: readonly string[], versionOffset: number) {
  if (!cache.getVersionedSnapshot) return undefined;
  const addressDigest = snapshotDigest(JSON.stringify(address));
  const batch = await cache.getVersionedSnapshot(keys, versionOffset, `public-page-snapshot:v2:${addressDigest}:`);
  return batch && { ...batch, addressDigest };
}

export async function readPageSnapshot(
  cache: Cache,
  address: SnapshotAddress,
  routing: string | null | undefined,
  prefetched?: readonly (string | null)[],
  batch?: SnapshotBatch,
  useArchive = false,
) {
  const keys = pageSnapshotVersionKeys(address.host, address.path, address.locale);
  if (!keys || routing === undefined) return undefined;
  const versions = prefetched ?? await cache.getMany(keys).catch(() => []);
  if (versions.length !== keys.length || versions[1] !== routing) return undefined;
  const prefetchedSnapshot = batch?.snapshot;
  const legacyKey = () => "public-page-snapshot:v1:" + snapshotDigest(JSON.stringify([address, versions]));
  const key = prefetchedSnapshot?.key ?? legacyKey();
  const read = async () => parseSnapshot(await cache.get(key).catch(() => null), address);
  let value = prefetchedSnapshot ? parseSnapshot(prefetchedSnapshot.value, address) : await read();
  if (!value && prefetchedSnapshot) {
    const stored = await cache.get(legacyKey()).catch(() => null);
    value = parseSnapshot(stored, address);
    if (value && stored) {
      await cache.putIfAbsent?.(key, stored, { expirationTtl: snapshotTtl(value) }).catch(() => undefined);
    }
  }
  const isCurrent = async () => {
    const current = await cache.getMany(keys).catch(() => []);
    return current.length === keys.length && versions.every((version, index) => version === current[index]);
  };
  const archive = useArchive ? createSnapshotArchive(cache, address, legacyKey, isCurrent) : undefined;
  if (!value && archive) {
    const restored = await archive.read();
    if (restored) {
      value = restored.page;
      if (restored.remainingTtl >= 60) await cache.put(key, JSON.stringify(value), { expirationTtl: restored.remainingTtl }).catch(() => undefined);
    }
  }
  return {
    value,
    archive: archive?.publish,
    entryGeneration: versions[0],
    translationGeneration: versions[3],
    referenceHintKey() {
      if (!cache.getVersionedSnapshot || (cache.getManyBatchSize ?? 0) < 128) return;
      return "public-page-snapshot:refs:" + (batch?.addressDigest ?? snapshotDigest(JSON.stringify(address)));
    },
    async build(load: () => Promise<PublicPagePayload>, rebuild = false, deferPublication = false) {
      let flights = builds.get(cache);
      if (!flights) {
        flights = new Map();
        builds.set(cache, flights);
      }
      const start = async (publication: BuildFlight["publication"]): Promise<BuildResult> => {
        const leaseKey = `public-page-snapshot-build:${key}`;
        let release: (() => Promise<void>) | null | undefined;
        if (!value && !rebuild && cache.acquireLease) {
          const deadline = performance.now() + snapshotBuildLeaseMs;
          release = await cache.acquireLease(leaseKey, snapshotBuildLeaseMs).catch(() => undefined);
          if (release === null) await waitForCacheLeaseRelease(cache, leaseKey, deadline).catch(() => undefined);
        }
        try {
          if (release !== undefined) {
            const filled = await read();
            if (filled && await isCurrent()) return filled;
          }
          const page = await load();
          if (page.kind !== "page" || (!page.translationComplete && value?.translationComplete)) return page;
          const { consentVisit: _visit, ...snapshot } = page;
          const stored = page.translationComplete
            ? snapshot
            : { page: snapshot, expiresAt: Date.now() + temporarySnapshotTtl * 1000 } satisfies TemporarySnapshot;
          const body = JSON.stringify(stored);
          if (textEncoder.encode(body).byteLength <= maximumSnapshotBytes) {
            const expirationTtl = snapshotTtl(page);
            const publish = async () => {
              const written = await cache.putIfVersionsMatch?.(key, body, keys.map((name, index) => [name, versions[index]!] as const), expirationTtl)
                .catch(() => false);
              if (written === undefined && await isCurrent()) {
                await cache.put(key, body, { expirationTtl }).catch(() => undefined);
              }
            };
            if (deferPublication && !rebuild) {
              publication.pending = publish().finally(() => release?.().catch(() => undefined));
              readWorkersRequestWaitUntil()?.(publication.pending);
            } else {
              await publish();
            }
          }
          return page;
        } finally {
          if (!publication.pending) await release?.().catch(() => undefined);
        }
      };
      let flight = flights.get(key);
      if (!flight) {
        const publication: BuildFlight["publication"] = {};
        const page = start(publication);
        flight = { page, publication };
        flights.set(key, flight);
        const activeFlights = flights;
        const clear = () => activeFlights.delete(key);
        void page.then(() => publication.pending).then(clear, clear);
      }
      const page = await flight.page;
      if (!deferPublication || rebuild) await flight.publication.pending;
      return page;
    },
  };
}

function createSnapshotArchive(cache: Cache, address: SnapshotAddress,
  versionedKey: () => string, isCurrent: () => Promise<boolean>) {
  const archiveKey = () => `${pageSnapshotArchivePrefix}v2:${versionedKey().slice("public-page-snapshot:v1:".length)}`;
  let stored: Promise<{ page: Snapshot; remainingTtl: number } | undefined> | undefined;
  const read = () => stored ??= readArchive();
  async function readArchive() {
    const raw = await cache.get(archiveKey());
    if (!raw) return;
    try {
      const envelope = JSON.parse(raw) as { version?: unknown; expiresAt?: number; payload?: Snapshot };
      const remainingTtl = Math.floor(((envelope.expiresAt ?? 0) - Date.now()) / 1000);
      if (envelope.version !== versionedKey() || !Number.isFinite(remainingTtl) || remainingTtl <= 0) return;
      const page = matchingSnapshot(envelope.payload, address);
      if (page?.translationComplete && page.cache === "public") return { page, remainingTtl };
    } catch {
      return;
    }
  }
  return {
    async read() {
      try {
        return await read();
      } catch (error) {
        log.warn({ module: "cms", feature: "page-snapshot-archive", message: `Unable to read archive for ${address.host}${address.path}`, error });
      }
    },
    async publish(page: BuildResult) {
      if (page.kind !== "page" || page.cache !== "public" || !page.translationComplete) return;
      const { consentVisit: _visit, ...snapshot } = page as Page;
      const expirationTtl = snapshotTtl(snapshot);
      if (((await read())?.remainingTtl ?? 0) > expirationTtl / 2) return;
      const expiresAt = Date.now() + expirationTtl * 1000;
      const body = JSON.stringify({ version: versionedKey(), expiresAt, payload: snapshot });
      if (textEncoder.encode(body).byteLength > maximumSnapshotBytes || !await isCurrent()) return;
      await cache.put(archiveKey(), body, { expirationTtl });
    },
  };
}

function snapshotTtl(page: Snapshot) {
  return page.translationComplete ? 86_400 : temporarySnapshotTtl;
}

function parseSnapshot(stored: string | null, address: { themeId: string; locale: string }) {
  if (!stored) return undefined;
  try {
    const parsed = JSON.parse(stored) as Snapshot | TemporarySnapshot;
    const page = "page" in parsed && "expiresAt" in parsed
      ? Number.isFinite(parsed.expiresAt) && parsed.expiresAt > Date.now() ? parsed.page : undefined
      : parsed.translationComplete === true ? parsed : undefined;
    return matchingSnapshot(page, address);
  } catch {
    return undefined;
  }
}

function matchingSnapshot(page: Snapshot | undefined, address: { themeId: string; locale: string }) {
  if (page?.kind === "page" && page.status === 200 && page.themeId === address.themeId && page.locale === address.locale) return page;
}

function snapshotDigest(value: string) {
  return bytesToHex(sha256(textEncoder.encode(value)));
}
