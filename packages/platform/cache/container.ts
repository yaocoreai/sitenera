import type { Cache } from "@platform/cache/contracts.ts";

export async function openCache(
  environment: Readonly<Record<string, unknown>>,
): Promise<Cache> {
  const { openConfiguredRedisCache } = await import("./redis.ts");
  const { readAppName } = await import("../redis/key.ts");
  const { requireCacheRedisUrl } = await import("../environment/read.ts");
  return openConfiguredRedisCache(requireCacheRedisUrl(environment), readAppName(environment), environment);
}
