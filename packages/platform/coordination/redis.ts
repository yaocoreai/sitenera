import { withRedis } from "@platform/cache/redis.ts";
import { redisFeatureKey } from "@platform/redis/key.ts";
import type { Coordination } from "@platform/coordination/contracts.ts";
import { createTrackedCoordination } from "@platform/coordination/tracked.ts";

export function createRedisCoordination(url: string, appName: string): Coordination {
  return createTrackedCoordination(async (resourceName, ttlMs) => {
    const result = await withRedis("coordination", url, (redis) =>
      redis.set(
        redisFeatureKey(appName, "coordination", resourceName),
        crypto.randomUUID(),
        "PX",
        ttlMs,
        "NX",
      ),
    );
    return result === "OK";
  });
}
