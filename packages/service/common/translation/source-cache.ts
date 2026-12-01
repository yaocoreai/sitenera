import { enqueueCacheKey } from "../cache/singleflight.ts";
import type { Cache } from "@platform/cache/contracts.ts";
import type { TranslationRecord } from "./contracts.ts";
import { translationSettings } from "./settings.ts";

export type TranslationSourceHead = Readonly<{
  version: number;
  checksum: string;
}>;

export function translationRecordMatchesSource(record: TranslationRecord, source: TranslationSourceHead) {
  return record.sourceVersion === source.version &&
    (record.sourceChecksum == null || record.sourceChecksum === source.checksum);
}

export async function translationSourceCacheKey(key: string) {
  const readable = `translation:source:${key}`;
  if (utf8Bytes(readable) <= 512) return readable;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key));
  const hex = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return `translation:source:digest:${hex}`;
}

export function readSourceHead(value: string | null): TranslationSourceHead | undefined {
  if (value === null) return undefined;
  let parsed: TranslationSourceHead;
  try {
    parsed = JSON.parse(value) as TranslationSourceHead;
  } catch {
    return undefined;
  }
  if (!parsed || !Number.isSafeInteger(parsed.version) || parsed.version < 1) return undefined;
  if (typeof parsed.checksum !== "string" || !/^[0-9a-f]{64}$/.test(parsed.checksum)) return undefined;
  return { version: parsed.version, checksum: parsed.checksum };
}

export async function rememberSourceHead(cache: Cache, key: string, head: TranslationSourceHead) {
  const cacheKey = await translationSourceCacheKey(key);
  await enqueueCacheKey(cache, cacheKey, async () => {
    const current = readSourceHead(await cache.get(cacheKey));
    if (current && current.version > head.version) return;
    if (current?.version === head.version && current.checksum === head.checksum) return;
    await cache.put(cacheKey, JSON.stringify({ version: head.version, checksum: head.checksum }), { expirationTtl: translationSettings().sourceCacheTtl });
  });
}

export async function forgetSourceHead(cache: Cache | undefined, key: string, maxVersion?: number) {
  if (!cache) return;
  const cacheKey = await translationSourceCacheKey(key);
  await enqueueCacheKey(cache, cacheKey, async () => {
    if (maxVersion !== undefined) {
      const current = readSourceHead(await cache.get(cacheKey));
      if (current && current.version > maxVersion) return;
    }
    await cache.delete(cacheKey);
  });
}

function utf8Bytes(value: string) {
  return new TextEncoder().encode(value).byteLength;
}
