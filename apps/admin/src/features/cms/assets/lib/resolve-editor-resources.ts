import type { QueryClient } from "@tanstack/react-query";

import { cmsApi } from "@admin/api/modules/cms";
import { resolveCached } from "@admin/common/query/resolve-cached";
import { planAssetResolveRequests } from "./resolve-plan";

export type ResolvedEditorResource = {
  kind?: string;
  id: string;
  type?: string;
  name?: string;
  url?: string;
  alt?: string;
  provider?: string;
  contentType?: string;
  resourceId?: string;
  posterExtensionId?: string;
  poster?: { url?: string };
  remark?: string;
};

type CachedEditorResource = {
  key: string;
  item: ResolvedEditorResource;
};

export function editorResourceCacheScope(siteId: string) {
  return ["cms-asset", siteId] as const;
}

export function loadEditorResources(siteId: string) {
  return async (keys: readonly string[]): Promise<CachedEditorResource[]> => {
    const requests = planAssetResolveRequests({
      cmsAssetIds: keys.flatMap((key) => key.startsWith("cms:") ? [key.slice(4)] : []),
      storageIds: keys.flatMap((key) => key.startsWith("storage:") ? [key.slice(8)] : []),
    });
    if (!requests.length) return [];
    const pages = await Promise.all(requests.map((request) => cmsApi.asset.resolve({ siteId, ...request })));
    return pages.flat().map((item: ResolvedEditorResource) => ({
      key: `${item.kind === "storage" ? "storage" : "cms"}:${item.id}`,
      item,
    }));
  };
}

export function resolveEditorResources(
  client: QueryClient,
  siteId: string,
  input: { cmsAssetIds?: readonly string[]; storageIds?: readonly string[] },
) {
  const ids = [
    ...(input.cmsAssetIds ?? []).map((id) => `cms:${id}`),
    ...(input.storageIds ?? []).map((id) => `storage:${id}`),
  ];
  return resolveCached(client, {
    scope: editorResourceCacheScope(siteId),
    ids,
    load: loadEditorResources(siteId),
    idOf: (row) => row.key,
  }).then((rows) => rows.map((row) => row.item));
}
