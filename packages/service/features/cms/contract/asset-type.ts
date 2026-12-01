import type { UniqueStringList } from "./value-type.ts";

export const cmsAssetTypes = ["file", "image", "audio", "video"] as const;
export const cmsLinkAssetType = "link" as const;
export const cmsStoredAssetTypes = [...cmsAssetTypes, cmsLinkAssetType] as const;

export type CmsAssetType = (typeof cmsAssetTypes)[number];
export type CmsStoredAssetType = (typeof cmsStoredAssetTypes)[number];

export const cmsPublicAssetBuckets = ["image", "file", "audio", "video", "link"] as const satisfies readonly CmsStoredAssetType[];
type PublicBucketsCoverStored = CmsStoredAssetType extends (typeof cmsPublicAssetBuckets)[number]
  ? (typeof cmsPublicAssetBuckets)[number] extends CmsStoredAssetType ? true : never
  : never;
const publicBucketsCoverStored: PublicBucketsCoverStored = true;
void publicBucketsCoverStored;
type AssetTypesAreUnique = UniqueStringList<typeof cmsAssetTypes> extends true ? true : never;
type StoredAssetTypesAreUnique = UniqueStringList<typeof cmsStoredAssetTypes> extends true ? true : never;
type PublicBucketsAreUnique = UniqueStringList<typeof cmsPublicAssetBuckets> extends true ? true : never;
const assetTypesAreUnique: AssetTypesAreUnique = true;
const storedAssetTypesAreUnique: StoredAssetTypesAreUnique = true;
const publicBucketsAreUnique: PublicBucketsAreUnique = true;
void assetTypesAreUnique;
void storedAssetTypesAreUnique;
void publicBucketsAreUnique;
