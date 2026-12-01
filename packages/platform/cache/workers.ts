import {
  assertCacheKey,
  assertExpirationTtl,
  type Cache,
} from "@platform/cache/contracts.ts";
import { documentVersionAddress, documentVersionEpoch, documentVersionLogicalKeys, documentVersionPrefix, openDocumentVersionPublisher, parseDocumentVersionRecord } from "./document-versions.ts";

const minimumKvExpirationTtlSeconds = 60;
const kvReadBatchSize = 20;

type KvPage = {
  keys?: readonly { name?: string }[];
  list_complete?: boolean;
  cursor?: string;
};

type KvBinding = {
  get(key: string): Promise<string | null>;
  get(keys: string[]): Promise<Map<string, string | null>>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
  delete(key: string): Promise<void>;
  list?(options: { cursor?: string; limit: number; prefix?: string }): Promise<KvPage>;
};

export async function openCache(
  environment: Readonly<Record<string, unknown>>,
): Promise<Cache> {
  const configuredBinding = environment.SERVICE_CACHE;
  if (!isKvBinding(configuredBinding)) {
    throw new Error("SERVICE_CACHE binding is not configured");
  }
  const binding = configuredBinding;
  const epoch = documentVersionEpoch(environment.CLOUDFLARE_DOCUMENT_VERSION_EPOCH);
  const publish = epoch && openDocumentVersionPublisher(environment);
  const address = (key: string) => epoch ? documentVersionAddress(epoch, key) : undefined;
  async function getMany(keys: readonly string[]) {
    const logical = keys.map(key => {
      const version = address(assertCacheKey(key));
      return { key: version?.key ?? key, field: version?.field };
    });
    const physical = [...new Set(logical.map(({ key }) => key))];
    const values = new Map<string, string | null>();
    for (let start = 0; start < physical.length; start += kvReadBatchSize) {
      const batch = physical.slice(start, start + kvReadBatchSize);
      const read = await readBatch(binding, batch);
      batch.forEach((key, index) => values.set(key, read[index] ?? null));
    }
    const versions = new Map<string, ReturnType<typeof parseDocumentVersionRecord>>();
    return logical.map(({ key, field }) => {
      const value = values.get(key) ?? null;
      if (field === undefined) return value;
      if (key === documentVersionPrefix + epoch + ":site" && value === null) {
        throw new Error("Document version epoch is not initialized");
      }
      let record = versions.get(key);
      if (!record) {
        record = parseDocumentVersionRecord(value);
        versions.set(key, record);
      }
      return record[field] ?? null;
    });
  }
  return {
    async get(key) {
      if (address(key)) return (await getMany([key]))[0] ?? null;
      const value = await binding.get(assertCacheKey(key));
      return typeof value === "string" ? value : null;
    },
    getMany,
    async put(key, value, options) {
      if (typeof value !== "string") throw new Error("Invalid cache value");
      const ttl = assertExpirationTtl(options?.expirationTtl);
      const version = address(assertCacheKey(key));
      if (version && publish) {
        if (ttl !== undefined) throw new Error("Document versions do not expire");
        await publish(version.key, version.field, value);
        return;
      }
      if (key.startsWith(documentVersionPrefix)) throw new Error("Document version records are reserved");
      await binding.put(
        assertCacheKey(key),
        value,
        ttl === undefined
          ? undefined
          : { expirationTtl: Math.max(ttl, minimumKvExpirationTtlSeconds) },
      );
    },
    async delete(key) {
      const version = address(assertCacheKey(key));
      if (version && publish) return publish(version.key, version.field, null);
      if (key.startsWith(documentVersionPrefix)) throw new Error("Document version records are reserved");
      await binding.delete(assertCacheKey(key));
    },
    async list() {
      if (typeof binding.list !== "function") throw new Error("Cache list is not configured");
      return (await listBindingKeys(binding)).filter(key => !key.startsWith(documentVersionPrefix));
    },
  };
}

async function readBatch(binding: KvBinding, keys: string[]) {
  if (keys.length === 1) return [await binding.get(keys[0]!)];
  try {
    const values = await binding.get([...new Set(keys)]);
    if (values instanceof Map) return keys.map((key) => values.get(key));
  } catch (error) {
    if (!(error instanceof TypeError) && !(error instanceof Error && /\b413\b/.test(error.message))) throw error;
  }
  return Promise.all(keys.map((key) => binding.get(key)));
}

function isKvBinding(value: unknown): value is KvBinding {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.get === "function" &&
    typeof candidate.put === "function" &&
    typeof candidate.delete === "function"
  );
}

async function listBindingKeys(binding: KvBinding, prefix?: string): Promise<string[]> {
  if (typeof binding.list !== "function") throw new Error("Cache list is not configured");
  const names: string[] = [];
  const seenNames = new Set<string>();
  const seenCursors = new Set<string>();
  let cursor: string | undefined;
  for (;;) {
    if (cursor !== undefined) {
      if (seenCursors.has(cursor)) throw new Error("Cache list returned a repeated cursor");
      seenCursors.add(cursor);
    }
    const page = await binding.list({ limit: 1000, ...(cursor ? { cursor } : {}), ...(prefix ? { prefix } : {}) });
    for (const key of page.keys ?? []) {
      if (!key.name || key.name.length > 1024) continue;
      if (seenNames.has(key.name)) continue;
      seenNames.add(key.name);
      names.push(key.name);
    }
    if (page.list_complete) return names.sort();
    if (!page.cursor) throw new Error("Cache list did not return a cursor");
    cursor = page.cursor;
  }
}

export async function migrateDocumentVersions(binding: unknown, epoch: string, direction: "pack" | "unpack") {
  if (!documentVersionEpoch(epoch) || !isKvBinding(binding)) throw new Error("Document version migration requires KV and an epoch");
  const scope = documentVersionPrefix + epoch + ":";
  const site = scope + "site";
  const packedKeys = (await listBindingKeys(binding, scope)).filter(key => key.startsWith(scope));
  if (direction === "pack") {
    if (packedKeys.length || await binding.get(site) !== null) {
      throw new Error("Choose an unused document version epoch");
    }
    const records = new Map<string, Record<string, string | null>>([[site, {}]]);
    const names = await listBindingKeys(binding, "page-document-generation:");
    const logical = names.flatMap(key => {
      const address = documentVersionAddress(epoch, key);
      return address ? [{ logical: key, ...address }] : [];
    });
    for (let offset = 0; offset < logical.length; offset += kvReadBatchSize) {
      const group = logical.slice(offset, offset + kvReadBatchSize);
      const values = await readBatch(binding, group.map(item => item.logical));
      group.forEach(({ key, field }, index) => {
        const record = records.get(key) ?? {};
        record[field] = values[index] ?? null;
        records.set(key, record);
      });
    }
    for (const [key, record] of records) if (key !== site) await binding.put(key, JSON.stringify(record));
    await binding.put(site, JSON.stringify(records.get(site)));
    return { records: records.size, versions: logical.length };
  }

  if (await binding.get(site) === null) throw new Error("Document version epoch is not initialized");
  const packed = [...new Set([site, ...packedKeys])];
  let versions = 0;
  for (const key of packed) {
    const record = parseDocumentVersionRecord(await binding.get(key));
    for (const [field, logical] of Object.entries(documentVersionLogicalKeys(key, epoch))) {
      const value = record[field];
      if (typeof value === "string") await binding.put(logical, value);
      else await binding.delete(logical);
      versions++;
    }
  }
  return { records: packed.length, versions };
}
