import { assetResourceDriverAddress } from "../../contract/asset-driver.ts";
import { Button } from "@admin/common/ui/button";
import type { CmsAssetResource } from "../lib/asset";
import { t } from "@admin/common/i18n";

type Input = Readonly<{
  resource: CmsAssetResource;
  resourceDriverKey?: string;
  canCreate: boolean;
  canDelete: boolean;
  onAdd: (resource: CmsAssetResource) => void;
  onDeleteMissing: (resource: CmsAssetResource) => void;
}>;

/** Card preview CTA for Storage-source abnormal states (shared by manage + selector). */
export function renderStorageResourcePreviewAction({
  resource,
  resourceDriverKey,
  canCreate,
  canDelete,
  onAdd,
  onDeleteMissing,
}: Input) {
  if (assetResourceDriverAddress(resourceDriverKey ?? "") !== "storage") return null;
  // Registration is independent of public delivery (`capabilities.select`).
  if (!resource.extensionId && canCreate)
    return (
      <Button type="button" size="sm" onClick={() => onAdd(resource)}>
        {t("Add to assets")}</Button>
    );
  if (
    resource.extensionId &&
    resource.resolution === "missing" &&
    canDelete
  )
    return (
      <Button
        type="button"
        size="sm"
        variant="destructive"
        onClick={() => onDeleteMissing(resource)}
      >
        {t("Delete")}</Button>
    );
  return null;
}
