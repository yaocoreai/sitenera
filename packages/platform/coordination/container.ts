import type { Coordination } from "@platform/coordination/contracts.ts";

export async function openCoordination(
  environment: Readonly<Record<string, unknown>>,
): Promise<Coordination> {
  const { requireCoordinationRedisUrl } = await import("../environment/read.ts");
  const { readAppName } = await import("../redis/key.ts");
  const { createRedisCoordination } = await import("./redis.ts");
  return createRedisCoordination(
    requireCoordinationRedisUrl(environment),
    readAppName(environment),
  );
}
