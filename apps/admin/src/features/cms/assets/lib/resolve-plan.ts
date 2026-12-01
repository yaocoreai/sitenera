import { chunkIds } from "@admin/common/query/resolve-cached";

const resolveLimit = 100;

export function planAssetResolveRequests(input: {
  cmsAssetIds?: readonly string[];
  storageIds?: readonly string[];
}) {
  const assetChunks = chunkIds(input.cmsAssetIds ?? [], resolveLimit);
  const storageChunks = chunkIds(input.storageIds ?? [], resolveLimit);
  const count = Math.max(assetChunks.length, storageChunks.length);
  return Array.from({ length: count }, (_, index) => ({
    ...(assetChunks[index]?.length ? { cmsAssetIds: assetChunks[index] } : {}),
    ...(storageChunks[index]?.length ? { storageIds: storageChunks[index] } : {}),
  }));
}
