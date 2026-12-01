import type { Cache, Database } from "@platform/capability/contracts.ts";
import type { AppContext } from "../app/context.ts";

type StoragePublicationChanged = (database: Database, cache: Cache, entryIds: readonly string[], app?: AppContext) => Promise<void>;

let listener: StoragePublicationChanged | undefined;

export function registerStoragePublicationChanged(next: StoragePublicationChanged) {
  listener = next;
}

export async function notifyStoragePublicationChanged(database: Database, cache: Cache, entryIds: readonly string[], app?: AppContext) {
  if (!entryIds.length || !listener) return;
  await listener(database, cache, entryIds, app);
}
