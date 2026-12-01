import { assertNamespaceKey } from "./namespace.ts";

export function assertBackgroundDefinitionKey(key: string): void {
  try {
    assertNamespaceKey(key, "definition key");
  } catch {
    throw new Error(`Invalid definition key: ${key}`);
  }
}

export function assertBackgroundDefinitionRevision(revision: number | undefined): void {
  if (revision !== undefined && (!Number.isSafeInteger(revision) || revision < 1))
    throw new Error('Definition revision must be a positive integer')
}
