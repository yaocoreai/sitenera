declare global {
  interface Window {
    adminChunkRecovery?: {
      ignoreOptional(error: unknown): void;
      expectReload(error: unknown, destination?: string): Promise<boolean> | undefined;
    };
  }
}

export function ignoreOptionalAdminChunkFailure(error: unknown) {
  if (typeof window !== "undefined") window.adminChunkRecovery?.ignoreOptional(error);
}

export function expectAdminChunkReload(error: unknown, destination?: string) {
  return window.adminChunkRecovery?.expectReload(error, destination) ?? Promise.resolve(false);
}
