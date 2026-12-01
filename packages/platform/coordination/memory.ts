import { createTrackedCoordination } from "@platform/coordination/tracked.ts";
import type { Coordination } from "@platform/coordination/contracts.ts";

export function createMemoryCoordination(now: () => number = Date.now): Coordination {
  const claims = new Map<string, number>();
  let attempts = 0;
  return createTrackedCoordination(async (resourceName, ttlMs) => {
    const current = now();
    if (++attempts % 256 === 0) {
      for (const [name, expiresAt] of claims) {
        if (expiresAt <= current) claims.delete(name);
      }
    }
    if ((claims.get(resourceName) ?? 0) > current) return false;
    claims.set(resourceName, current + ttlMs);
    return true;
  }, now);
}
