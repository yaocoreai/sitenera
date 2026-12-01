import { assetResourceDriverAddress } from "../../contract/asset-driver.ts";
import type { CmsRecordStatus } from "../../contract/record-status.ts";

export type CmsAssetEditorMetadata = {
  titleOverride?: string | null;
  alt?: string | null;
  width?: number | null;
  height?: number | null;
  durationSeconds?: number | null;
  publishedAt?: string | null;
  posterExtensionId?: string | null;
  status: CmsRecordStatus;
};

/** A missing storage file has no catalog row, so metadata is saved on the CMS record. */
export function cmsAssetEditorPersistsStorageEntry(
  resourceDriverKey: string | undefined,
  resolution: unknown,
) {
  return assetResourceDriverAddress(resourceDriverKey ?? "") === "storage" && resolution !== "missing";
}

/** External and embed assets deliver from a fixed address. The editor can show it, not change it. */
export function cmsAssetEditorViewableAddress(input: {
  resourceDriverKey?: string;
  resolution?: unknown;
  deliveryUrl?: string | null;
  resourceId?: string | null;
}) {
  if (cmsAssetEditorPersistsStorageEntry(input.resourceDriverKey, input.resolution)) return "";
  const delivery = input.deliveryUrl?.trim() ?? "";
  if (delivery) return delivery;
  const resourceId = input.resourceId?.trim() ?? "";
  return resourceId.startsWith("https://") ? resourceId : "";
}

/** Omitted editor fields stay unchanged. Null clears a field the editor showed. */
export function cmsAssetEditorMetadataPatch(value: CmsAssetEditorMetadata) {
  return {
    titleOverride: value.titleOverride ?? null,
    ...("alt" in value ? { alt: value.alt ?? null } : {}),
    ...("width" in value ? { width: value.width ?? null } : {}),
    ...("height" in value ? { height: value.height ?? null } : {}),
    ...("durationSeconds" in value
      ? { durationSeconds: value.durationSeconds ?? null }
      : {}),
    ...("publishedAt" in value ? { publishedAt: value.publishedAt ?? null } : {}),
    ...("posterExtensionId" in value
      ? { posterExtensionId: value.posterExtensionId ?? null }
      : {}),
    status: value.status,
  };
}
