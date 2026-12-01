const coordinationResourceNamePattern = /^[A-Za-z0-9][A-Za-z0-9:._/-]{0,255}$/;
export const maximumCoordinationTtlMs = 86_400_000;

export function validateCoordinationClaim(resourceName: string, ttlMs: number): void {
  if (!coordinationResourceNamePattern.test(resourceName)) {
    throw new Error("Invalid coordination resource name");
  }
  validateCoordinationTtl(ttlMs);
}

export function validateCoordinationTtl(ttlMs: number): void {
  if (!Number.isSafeInteger(ttlMs) || ttlMs <= 0 || ttlMs > maximumCoordinationTtlMs) {
    throw new Error("Invalid coordination claim TTL");
  }
}
