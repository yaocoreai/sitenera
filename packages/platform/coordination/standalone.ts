import type { Coordination } from "@platform/coordination/contracts.ts";

export async function openCoordination(
  environment: Readonly<Record<string, unknown>>,
): Promise<Coordination> {
  const { readCoordinationRedisUrl } = await import("../environment/read.ts");
  const redisUrl = readCoordinationRedisUrl(environment);
  if (redisUrl) {
    const { readAppName } = await import("../redis/key.ts");
    const { createRedisCoordination } = await import("./redis.ts");
    return createRedisCoordination(redisUrl, readAppName(environment));
  }
  const { createMemoryCoordination } = await import("./memory.ts");
  return createMemoryCoordination();
}
