import { jsoncHasProperty } from "../jsonc.ts";

export {
  type CacheBackend,
  cacheBackend,
  clearFileCache,
  clearKvCache,
  clearRedisCache,
  deleteCacheEntry,
  fileCacheRoot,
  redisCachePrefix,
  runCacheCommand,
} from "@platform/cache/clear.ts";

export function hasKvNamespaces(config: string): boolean {
  return jsoncHasProperty(config, "kv_namespaces");
}
