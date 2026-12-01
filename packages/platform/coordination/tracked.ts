import { validateCoordinationClaim } from "@platform/coordination/claim.ts";
import type { Coordination, CoordinationDiagnostics } from "@platform/coordination/contracts.ts";

export function createTrackedCoordination(
  claim: (resourceName: string, ttlMs: number) => Promise<boolean>,
  now: () => number = Date.now,
): Coordination {
  const claims = new Map<string, { createdAt: string; expiresAt: string }>();
  let claimAttempts = 0;
  let claimSuccesses = 0;
  let claimConflicts = 0;
  let expiredTakeovers = 0;
  return {
    async claim(resourceName, ttlMs) {
      validateCoordinationClaim(resourceName, ttlMs);
      claimAttempts += 1;
      const previous = claims.get(resourceName);
      const current = now();
      const claimed = await claim(resourceName, ttlMs);
      if (claimed) {
        claimSuccesses += 1;
        if (previous && Date.parse(previous.expiresAt) <= current) expiredTakeovers += 1;
        claims.delete(resourceName);
        claims.set(resourceName, {
          createdAt: new Date(current).toISOString(),
          expiresAt: new Date(current + ttlMs).toISOString(),
        });
        if (claims.size > 500) claims.delete(claims.keys().next().value!);
      } else {
        claimConflicts += 1;
      }
      return claimed;
    },
    async diagnostics(): Promise<CoordinationDiagnostics> {
      return {
        scope: "runtime-instance",
        claims: [...claims].slice(-500).map(([resourceName, value]) => ({
          resourceName,
          ...value,
        })),
        claimAttempts,
        claimSuccesses,
        claimConflicts,
        expiredTakeovers,
      };
    },
  };
}
