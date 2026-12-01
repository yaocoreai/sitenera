import type { QueryClient } from "@tanstack/react-query";
import { cmsApi } from "@admin/api/modules/cms";
import type { CmsSyncMode } from "@admin/api/modules/cms-sync";
import { notifyThemeSync, refreshAfterThemeSync } from "./sync-cache";

type ThemeSyncOperation = Readonly<{
  id: string;
  siteId: string;
  mode: CmsSyncMode;
  result: Promise<void>;
}>;

let latest: ThemeSyncOperation | undefined;
let running = false;

export function startThemeSync(client: QueryClient, siteId: string, mode: CmsSyncMode) {
  if (running && latest) return latest;
  const id = crypto.randomUUID();
  running = true;
  const result = cmsApi.sync.sync({ siteId, mode }).then(async (synced) => {
    notifyThemeSync(synced.siteId);
    await refreshAfterThemeSync(client, synced.siteId);
  }).finally(() => {
    running = false;
  });
  void result.catch(() => {});
  latest = { id, siteId, mode, result };
  return latest;
}

export function readThemeSync(id: string | undefined) {
  return id && latest?.id === id ? latest : undefined;
}
