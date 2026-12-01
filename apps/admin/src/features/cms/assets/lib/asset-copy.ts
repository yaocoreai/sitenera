import { cmsAssetStoredContentType } from "./preview-mime";
import { cmsApi } from "@admin/api/modules/cms";
import type { CmsAssetResource, CreateCmsAssetResourceExtension } from "./asset";

export function buildAssetCopyInput(
  asset: CmsAssetResource,
  directoryId?: string,
): CreateCmsAssetResourceExtension {
  const contentType = cmsAssetStoredContentType(asset);
  return {
    resourceId: asset.resourceId,
    type: asset.assetType,
    ...(asset.titleOverride ? { titleOverride: asset.titleOverride } : {}),
    ...(typeof asset.remark === "string" ? { remark: asset.remark } : {}),
    ...(asset.alt ? { alt: asset.alt } : {}),
    ...(contentType ? { contentType } : {}),
    ...(asset.width ? { width: asset.width } : {}),
    ...(asset.height ? { height: asset.height } : {}),
    ...(asset.durationSeconds ? { durationSeconds: asset.durationSeconds } : {}),
    ...(asset.publishedAt ? { publishedAt: asset.publishedAt } : {}),
    ...(asset.posterExtensionId
      ? { posterExtensionId: asset.posterExtensionId }
      : {}),
    directoryIds: directoryId ? [directoryId] : [],
    status: asset.extensionStatus ?? "active",
    ...(asset.extensionId ? { copyTranslationFromExtensionId: asset.extensionId } : {}),
  };
}

export async function createCopiedAssetExtension(
  sourceId: string,
  asset: CmsAssetResource,
  directoryId?: string,
) {
  return cmsApi.asset.extension.create({ sourceId: sourceId, ...buildAssetCopyInput(asset, directoryId) });
}
