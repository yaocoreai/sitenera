import type { Cache } from "@platform/capability/contracts.ts";

const readBatchSize = 20;
const writeBatchSize = 12;

export type RefCacheRecord = readonly [key: string, value: unknown];

export async function readCacheMany(cache: Cache, keys: readonly string[]): Promise<readonly (string | null)[]> {
  if (keys.length === 0) return [];
  const values: (string | null)[] = [];
  const batchSize = cache.getManyBatchSize ?? readBatchSize;
  for (let start = 0; start < keys.length; start += batchSize) {
    const batch = keys.slice(start, start + batchSize);
    const read = await cache.getMany(batch);
    values.push(...read.map((value) => (typeof value === "string" ? value : null)));
  }
  return values;
}

export async function writeRefCache(cache: Cache | undefined, entries: readonly RefCacheRecord[]) {
  if (!cache || !entries.length) return;
  if (cache.putMany) {
    await cache.putMany(entries.map(([key, value]) => [key, JSON.stringify(value)]));
    return;
  }
  await writeRefsInBatches(entries, ([key, value]) => cache.put(key, JSON.stringify(value)));
}

export async function readRefsInBatches<T>(ids: readonly string[], read: (id: string) => Promise<T>) {
  const uniqueIds = [...new Set(ids)];
  const result = new Map<string, T>();
  for (let start = 0; start < uniqueIds.length; start += readBatchSize) {
    const batch = uniqueIds.slice(start, start + readBatchSize);
    const values = await Promise.all(batch.map(read));
    batch.forEach((id, index) => result.set(id, values[index]!));
  }
  return result;
}

export async function writeRefsInBatches<T>(records: readonly T[], write: (record: T) => Promise<void>) {
  for (let start = 0; start < records.length; start += writeBatchSize) {
    const batch = records.slice(start, start + writeBatchSize);
    const results = await Promise.allSettled(batch.map(write));
    const failed = results.find((result) => result.status === "rejected");
    if (failed) throw failed.reason;
  }
}
