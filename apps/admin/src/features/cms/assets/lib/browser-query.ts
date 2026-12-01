import type { CmsRecordStatus } from "../../contract/record-status.ts";
import { assetDirectoryDriverBrowsesStorage, assetDirectoryDriverUsesVirtualFolders, assetProviderEditsLinkCopy, assetProviderEmbeds, assetResourceDriverCopiesLink } from "../../contract/asset-driver.ts";
import type { CmsAssetSource, CmsAssetResource } from "./asset";

export type AssetBrowserQueryParams = Readonly<{
  source: CmsAssetSource;
  directoryId?: string;
  directory?: string;
  keyword?: string;
  type?: string;
  status?: string;
  page: number;
  pageSize: number;
}>;

export function cmsAssetSelectorBrowseType(
  assetType?: CmsAssetResource["assetType"],
) {
  return assetType && assetType !== "file" ? assetType : "all";
}

export function cmsAssetSelectorBrowseTypeForSource(
  assetType: CmsAssetResource["assetType"] | undefined,
  providerKey?: string,
) {
  if (providerKey && assetProviderEmbeds(providerKey)) return "all";
  return cmsAssetSelectorBrowseType(assetType);
}

export function cmsAssetSelectorAcceptsType(
  assetType: CmsAssetResource["assetType"] | undefined,
  resourceType: string | undefined,
) {
  const wanted = cmsAssetSelectorBrowseType(assetType);
  return wanted === "all" || resourceType === wanted;
}

export function cmsAssetSelectorSources<T extends { resourceDriverKey?: string; providerKey?: string }>(
  sources: readonly T[],
  providerKeys?: readonly string[],
  includeSiteLink = false,
) {
  if (providerKeys?.length) {
    return sources.filter((source) => source.providerKey && providerKeys.includes(source.providerKey));
  }
  if (includeSiteLink) return [...sources];
  return sources.filter((source) => !assetProviderEditsLinkCopy(source.providerKey ?? "") && !assetResourceDriverCopiesLink(source.resourceDriverKey ?? ""));
}

/** Shared browse input for Asset manage page and selector sheet. */
export function buildAssetBrowserQueryInput({
  source,
  directoryId,
  directory,
  keyword,
  type = "all",
  status = "all",
  page,
  pageSize,
}: AssetBrowserQueryParams) {
  return {
    ...(assetDirectoryDriverBrowsesStorage(source.directoryDriverKey) && directory
      ? { directory }
      : {}),
    ...(assetDirectoryDriverUsesVirtualFolders(source.directoryDriverKey) && directoryId
      ? { directoryId }
      : {}),
    ...(keyword ? { keyword, includeSubfolders: true } : {}),
    ...(type !== "all"
      ? { type: type as CmsAssetResource["assetType"] }
      : {}),
    ...(status !== "all"
      ? { status: status as CmsRecordStatus }
      : {}),
    page,
    pageSize,
  };
}
