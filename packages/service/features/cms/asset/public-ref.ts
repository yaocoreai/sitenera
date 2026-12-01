import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import type { Database } from "@platform/capability/contracts.ts";
import { orm } from "@platform/database/builder.ts";
import { expr } from "@platform/database/expression.ts";
import { readWorkersRequestWaitUntil } from "@platform/service/host.ts";
import { readCacheMany } from "../page/ref-cache.ts";
import type { JsonValue } from "@platform/schema/index.ts";
import { publishedStorageAddress, publicStorageFileUrl, storageDeliveryFromRow, withStorageDelivery, type StorageDeliveryEntry, type StorageDeliveryRow } from "../../../common/storage/service.ts";
import { cmsPublicAssetFace } from "../value/resource-ref.ts";
import { assetResource } from "../value/resources.ts";
import { assetValueNames } from "./values.ts";
import { cmsStoredAssetRole } from "../contract/asset-role.ts";
import { assetProviderKeys, assetProviderUsesStorageCatalog } from "../contract/asset-driver.ts";
import { assetProvider, assetResourceDriverAddress, assetResourceDriverNamesFromCatalog, deliveryFor, siteStorageMountKey } from "./providers.ts";
import { assetCacheKey, assetPublicationGenerationKey, cmsRefQueryLimit, writeResolvedRefs, type CmsRefContext, type CmsRefKey, type CmsRefResolver, type CmsResolvedRef } from "../page/ref-type.ts";

type CachedAsset = {
  id: string;
  alt: string | null;
  title: string | null;
  remark: string | null;
  assetType: string;
  contentType: string | null;
  status: string;
  address: string;
  storage: boolean;
  resourceName: string;
  width: number | null;
  height: number | null;
  byteSize: number | null;
  posterExtensionId: string | null;
  poster: string | null;
  generation?: string | null;
};

type AssetBatch = {
  ids: Set<string>;
  closed: boolean;
  ready: Promise<Map<string, CachedAsset>>;
  resolve: (rows: Map<string, CachedAsset>) => void;
  reject: (error: unknown) => void;
};

const batches = new WeakMap<CmsRefContext, AssetBatch>();
const assetReadConcurrency = 2;
const assetBundleMinimum = 20;
const versionedAssetBundleMinimum = 10;
const assetBundleMaximum = 512;
const assetBundleBytes = 1024 * 1024;
const assetBundleTtl = 3600;
const textEncoder = new TextEncoder();

type PublicAssetFace = ReturnType<typeof cmsPublicAssetFace>;
type PublicAssetRecord = ReturnType<typeof publicAsset>;

const publicAssetTranslations = {
  link: (row: CachedAsset, record: PublicAssetRecord) => !row.title?.trim() ? [] : [{
    key: `cms.link.${row.id}`,
    source: { title: typeof row.title === "string" ? row.title : "" },
    apply(translated: JsonValue) {
      if (isRecord(translated) && typeof translated.title === "string" && translated.title.trim()) record.title = translated.title;
      return [];
    },
  }],
  stored: (row: CachedAsset, record: PublicAssetRecord) => !record.alt.trim() ? [] : [{
    key: `cms.storage.${row.id}`,
    source: { alt: record.alt },
    apply(translated: JsonValue) {
      if (isRecord(translated) && typeof translated.alt === "string" && translated.alt.trim()) record.alt = translated.alt;
      return [];
    },
  }],
} satisfies Record<PublicAssetFace, (row: CachedAsset, record: PublicAssetRecord) => { key: string; source: { title?: string; alt?: string }; apply(translated: JsonValue): readonly CmsResolvedRef[] }[]>;

const publicAssetFields = {
  stored(record: PublicAssetRecord, row: CachedAsset) {
    record.delivery = { type: "file", url: row.address };
  },
  link(record: PublicAssetRecord, row: CachedAsset) {
    record.remark = typeof row.remark === "string" ? row.remark : null;
  },
} satisfies Record<PublicAssetFace, (record: PublicAssetRecord, row: CachedAsset) => void>;

export const assetRef: CmsRefResolver = {
  ...assetResource,
  types: assetValueNames,
  resolve(ctx: CmsRefContext, refs: readonly CmsRefKey[]) {
    return resolveAssetRefs(ctx, refs);
  },
};

async function resolveAssetRefs(ctx: CmsRefContext, refs: readonly CmsRefKey[]): Promise<readonly CmsResolvedRef[]> {
  const rows = await shareAssetLoad(ctx, refs.map((ref) => ref.id));
  return refs.flatMap((ref) => {
    const row = rows.get(ref.id);
    if (!row || row.status !== "active") return [];
    const record = publicAsset(row);
    return [{
      reference: ref.reference,
      id: ref.id,
      record,
      refs: [],
      translations: publicAssetTranslations[cmsPublicAssetFace(row.assetType)](row, record),
    }];
  });
}

function shareAssetLoad(ctx: CmsRefContext, ids: readonly string[]) {
  let batch = batches.get(ctx);
  if (!batch || batch.closed) {
    let resolve!: (rows: Map<string, CachedAsset>) => void;
    let reject!: (error: unknown) => void;
    const ready = new Promise<Map<string, CachedAsset>>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    batch = { ids: new Set(), closed: false, ready, resolve, reject };
    batches.set(ctx, batch);
    const current = batch;
    queueMicrotask(() => {
      current.closed = true;
      loadAssets(ctx, [...current.ids]).then(current.resolve, current.reject);
    });
  }
  for (const id of ids) batch.ids.add(id);
  return batch.ready;
}

async function loadAssets(ctx: CmsRefContext, ids: readonly string[]) {
  const unique = [...new Set(ids)];
  const versioned = ctx.assetBundleGeneration != null &&
    unique.length >= versionedAssetBundleMinimum && unique.length < assetBundleMinimum;
  if (ctx.cache && ctx.assetBundleGeneration !== undefined &&
      (versioned || (unique.length >= assetBundleMinimum && unique.length <= assetBundleMaximum))) {
    const fingerprint = JSON.stringify([ctx.siteId, ctx.assetBundleGeneration, ctx.publicStorageBase ?? "", unique.slice().sort()]);
    const key = (versioned ? "asset-bundle:v2:" : "asset-bundle:v1:") + bytesToHex(sha256(textEncoder.encode(fingerprint)));
    const values = versioned
      ? await readCacheMany(ctx.cache, [key, ...unique.map(assetPublicationGenerationKey)]).catch(() => [])
      : [await ctx.cache.get(key).catch(() => null)];
    const versions = versioned && values.length === unique.length + 1
      ? new Map(unique.map((id, index) => [id, values[index + 1] ?? null]))
      : undefined;
    const cached = parseCachedJson(values[0] ?? null);
    if (Array.isArray(cached) && cached.length === unique.length && cached.every(isCachedAsset)) {
      const rows = new Map(cached.map(row => [row.id, row]));
      if (unique.every(id => rows.has(id) && (!versioned || (versions && rows.get(id)?.generation === versions.get(id))))) return rows;
    }
    const loaded = await readAssetBatches(ctx, unique);
    const rows = new Map(loaded.map(row => [row.id, row]));
    await attachPosters(ctx, loaded, rows);
    if (rows.size === unique.length && (!versioned || versions)) {
      const bytes = JSON.stringify(versions ? loaded.map(row => ({ ...row, generation: versions.get(row.id) ?? null })) : loaded);
      if (textEncoder.encode(bytes).byteLength <= assetBundleBytes) {
        const publish = ctx.cache.put(key, bytes, { expirationTtl: assetBundleTtl }).catch(() => undefined);
        const defer = readWorkersRequestWaitUntil();
        if (defer) defer(publish);
        else await publish;
      }
    }
    return rows;
  }
  const map = new Map<string, CachedAsset>();
  const missing: string[] = [];
  const cacheKey = (id: string) => assetCacheKey(id, ctx.publicStorageBase ?? "");
  const assetKeys = ctx.readAssetsFromDatabase ? [] : unique.map(cacheKey);
  const raw = ctx.cache ? await readCacheMany(ctx.cache, [...assetKeys, ...unique.map(assetPublicationGenerationKey)]) : [];
  const generations = new Map<string, string | null>();
  for (const [index, id] of unique.entries()) {
    const generation = raw[assetKeys.length + index] ?? null;
    generations.set(id, generation);
    const staged = ctx.versionedCache?.get(cacheKey(id));
    const value = isCachedAsset(staged) && (staged.generation ?? null) === generation
      ? staged : parseCachedJson(index < assetKeys.length ? raw[index] ?? null : null);
    if (isCachedAsset(value) && (value.generation ?? null) === generation) map.set(id, value);
    else missing.push(id);
  }
  const loaded = await readAssetBatches(ctx, missing);
  for (const record of loaded) map.set(record.id, record);
  await attachPosters(ctx, loaded, map);
  const entries = loaded.map(record => [cacheKey(record.id), {
    ...record, generation: generations.get(record.id) ?? null,
  }] as const);
  if (ctx.versionedCache) ctx.versionedCache.stage(entries);
  else await writeResolvedRefs(ctx, entries);
  return map;
}

type AssetRow = {
  id: string;
  alt: string | null;
  title: string | null;
  remark: string | null;
  asset_type: string;
  content_type: string | null;
  status: string;
  width: number | null;
  height: number | null;
  poster_extension_id?: string | null;
  resource_id: string;
  provider_key: string;
  source_status: string;
};

async function attachPosters(ctx: CmsRefContext, loaded: readonly CachedAsset[], map: Map<string, CachedAsset>) {
  const ids = [...new Set(loaded.flatMap((row) => row.posterExtensionId ? [row.posterExtensionId] : []))];
  if (!ids.length) return;
  const known = new Map<string, CachedAsset>();
  for (const id of ids) {
    const hit = map.get(id);
    if (hit) known.set(id, hit);
  }
  const missing = await readAssetBatches(ctx, ids.filter((id) => !known.has(id)));
  for (const record of missing) known.set(record.id, record);
  for (const row of loaded) {
    if (!row.posterExtensionId) continue;
    const poster = known.get(row.posterExtensionId);
    row.poster = poster && poster.status === "active" && cmsStoredAssetRole(poster.assetType, "poster") && poster.address ? poster.address : null;
  }
}

type AssetReadHost = Pick<CmsRefContext, "database" | "publicStorageBase">;

async function readAssetBatches(ctx: AssetReadHost, ids: readonly string[]) {
  const loaded: CachedAsset[] = [];
  const waveSize = cmsRefQueryLimit * (ctx.database.batchConcurrentReads ? assetReadConcurrency : 1);
  for (let start = 0; start < ids.length; start += waveSize) {
    const reads = [];
    for (let index = start; index < ids.length && index < start + waveSize; index += cmsRefQueryLimit) {
      reads.push(readAssets(ctx, ids.slice(index, index + cmsRefQueryLimit)));
    }
    for (const rows of await Promise.all(reads)) loaded.push(...rows);
  }
  return loaded;
}

const storageProviders = assetProviderKeys.filter(assetProviderUsesStorageCatalog);
const assetColumns = ["id", "alt", "title", "remark", "asset_type", "content_type", "status", "width", "height", "poster_extension_id", "resource_id"]
  .map(name => expr.col("e." + name));

export type PublicDownloadFile = Readonly<{ id: string; title: string; url: string }>;

export async function readPublicDownloadFiles(database: Database, ids: readonly string[], publicStorageBase?: string) {
  const files = new Map<string, PublicDownloadFile>();
  const deliveryBase = publicStorageBase?.startsWith("https://") ? publicStorageBase : undefined;
  for (let offset = 0; offset < ids.length; offset += cmsRefQueryLimit) {
    const assets = await readAssets({ database, publicStorageBase: deliveryBase }, ids.slice(offset, offset + cmsRefQueryLimit));
    for (const asset of assets) {
      if (asset.status !== "active" || asset.assetType !== "file" || !asset.address) continue;
      files.set(asset.id, { id: asset.id, title: publicAsset(asset).title.slice(0, 200), url: asset.address });
    }
  }
  return files;
}

async function readAssets(ctx: AssetReadHost, ids: readonly string[]) {
  const assets = orm(ctx.database).table("cms_asset_resource_extensions").as("e")
    .join("cms_asset_sources", "s", expr.eq(expr.col("s.id"), expr.col("e.source_id")))
    .where(expr.in(expr.col("e.id"), ids));
  const rows = await withStorageDelivery(
    assets, expr.col("e.resource_id"),
    expr.all(expr.eq(expr.col("s.status"), "active"), expr.in(expr.col("s.provider_key"), storageProviders)),
    ...assetColumns,
    expr.col("s.provider_key"), { expression: expr.col("s.status"), as: "source_status" },
  ).get<AssetRow & StorageDeliveryRow>();
  return rows.map(row => {
    const driver = row.source_status === "active" ? assetProvider(row.provider_key)?.resourceDriverKey ?? "" : "";
    return cachedAsset(ctx, row, driver, storageDeliveryFromRow(row));
  });
}

function cachedAsset(ctx: AssetReadHost, row: AssetRow, driver: string, file?: StorageDeliveryEntry): CachedAsset {
  const addressKind = assetResourceDriverAddress(driver);
  const entry = addressKind === "storage" && file?.visibility === "public" && file.mountKey === siteStorageMountKey() ? file : undefined;
  const address = addressKind === "resource"
    ? row.resource_id
    : addressKind === "storage"
      ? (entry?.storageKey && entry.deliveryPath ? storageAddress(ctx, row, entry.storageKey, entry.deliveryPath) : "")
      : addressKind === "delivery"
        ? (deliveryFor(row.provider_key, row.resource_id, row.content_type)?.url ?? "")
        : "";
  const authoredTitle = typeof row.title === "string" ? row.title.trim() : "";
  return {
    id: row.id,
    alt: row.alt,
    title: row.title,
    remark: row.remark,
    assetType: row.asset_type,
    contentType: row.content_type,
    status: row.status,
    address,
    storage: Boolean(entry && address),
    resourceName: authoredTitle ? "" : resourceName(driver, row.resource_id, file),
    width: typeof row.width === "number" ? row.width : null,
    height: typeof row.height === "number" ? row.height : null,
    byteSize: countedBytes(entry?.size),
    posterExtensionId: typeof row.poster_extension_id === "string" ? row.poster_extension_id : null,
    poster: null,
  };
}

function countedBytes(value: number | null | undefined) {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null;
}

function storageAddress(ctx: AssetReadHost, row: AssetRow, storageKey: string, deliveryPath: string) {
  const base = ctx.publicStorageBase;
  if (row.asset_type === "file" && storageKey === "default" && base?.startsWith("http://localhost:")) {
    return publishedStorageAddress(undefined, deliveryPath);
  }
  return publicStorageFileUrl(base, storageKey, deliveryPath);
}

function publicAsset(row: CachedAsset) {
  const url = row.address;
  const title = (typeof row.title === "string" && row.title.trim()) || row.resourceName || "";
  const record: { id: string; alt: string; title: string; remark?: string | null; contentType: string; url: string; delivery?: { type: "file"; url: string }; storage?: true; width?: number; height?: number; byteSize?: number; poster?: { url: string } } = {
    id: row.id,
    alt: typeof row.alt === "string" ? row.alt : "",
    title,
    contentType: typeof row.contentType === "string" ? row.contentType : "",
    url,
  };
  publicAssetFields[cmsPublicAssetFace(row.assetType)](record, row);
  if (row.storage) record.storage = true;
  if (typeof row.width === "number") record.width = row.width;
  if (typeof row.height === "number") record.height = row.height;
  if (row.byteSize !== null) record.byteSize = row.byteSize;
  if (row.poster) record.poster = { url: row.poster };
  return record;
}

function resourceName(driver: string, resourceId: string, file?: StorageDeliveryEntry) {
  const name = assetResourceDriverNamesFromCatalog(driver) && file?.logicalPath.split("/").filter(Boolean).at(-1);
  return name || resourceId;
}

function parseCachedJson(value: string | null): unknown {
  if (value === null) return undefined;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return undefined;
  }
}

function isCachedAsset(value: unknown): value is CachedAsset {
  if (!isRecord(value)) return false;
  return typeof value.id === "string" && typeof value.status === "string" && typeof value.address === "string" && typeof value.storage === "boolean" && typeof value.resourceName === "string" && (value.poster === null || typeof value.poster === "string") && (value.byteSize === null || countedBytes(typeof value.byteSize === "number" ? value.byteSize : null) !== null);
}

function isRecord(value: unknown): value is Record<string, JsonValue> & { alt?: unknown; id?: unknown; status?: unknown; address?: unknown } {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
