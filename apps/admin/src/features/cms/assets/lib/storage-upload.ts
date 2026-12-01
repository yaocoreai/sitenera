import { cmsBrowserAssetKindFromContentType } from "./asset-kind.ts";

export function cmsAssetStorageDeliveryPathPrefix(
  file: Readonly<{ type: string }>,
) {
  return cmsBrowserAssetKindFromContentType(file.type);
}
