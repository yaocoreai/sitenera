import type { BackgroundModule } from "./contribution.ts";
import type { QueueRegistry } from "./model/registry.ts";

let catalog: Readonly<{
  queues: QueueRegistry;
  modules: readonly BackgroundModule[];
}> | undefined;

export function resetBackgroundCatalog() {
  catalog = undefined;
}

export function registerBackgroundCatalog(input: Readonly<{
  queues: QueueRegistry;
  modules: readonly BackgroundModule[];
}>) {
  if (catalog) throw new Error("Background catalog is already registered");
  catalog = input;
}

export function registeredBackgroundCatalog() {
  if (!catalog) throw new Error("Background catalog is not registered");
  return catalog;
}
