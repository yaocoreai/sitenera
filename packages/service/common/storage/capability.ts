import type { BaseAppContext } from "../app/context.ts";
import type { Cache } from "@platform/cache/contracts.ts";
import type { Storage } from "./contracts.ts";

type StorageHost = BaseAppContext & {
  cache(): Promise<Cache>;
};

export async function createStorage(app: BaseAppContext): Promise<Storage> {
  const { openObjectStorage } = await import("@platform/storage/index.ts");
  const objectStorage = await openObjectStorage(app.platform.deployment, app.platform.environment);
  const cache = await (app as StorageHost).cache();
  const { createStorageService } = await import("./service.ts");
  return createStorageService({
    getCache: () => cache,
    getObjectStorage: () => objectStorage,
  });
}
