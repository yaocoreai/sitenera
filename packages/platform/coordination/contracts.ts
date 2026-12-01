export interface Coordination {
  claim(resourceName: string, ttlMs: number): Promise<boolean>;
  diagnostics(): Promise<CoordinationDiagnostics>;
}

export type CoordinationDiagnostics = Readonly<{
  scope: "runtime-instance";
  claims: readonly Readonly<{
    resourceName: string;
    createdAt: string;
    expiresAt: string;
  }>[];
  claimAttempts: number;
  claimSuccesses: number;
  claimConflicts: number;
  expiredTakeovers: number;
}>;
