import { cmsStoredAssetTypes, type CmsAssetType, type CmsStoredAssetType } from "./asset-type.ts";

export const cmsStoredAssetRoles = {
  file: { poster: false, imageAlt: false, youtubePoster: false, oembedDimensions: false },
  image: { poster: true, imageAlt: true, youtubePoster: false, oembedDimensions: false },
  audio: { poster: false, imageAlt: false, youtubePoster: false, oembedDimensions: true },
  video: { poster: false, imageAlt: false, youtubePoster: true, oembedDimensions: true },
  link: { poster: false, imageAlt: false, youtubePoster: false, oembedDimensions: false },
} as const satisfies Record<CmsStoredAssetType, {
  poster: boolean;
  imageAlt: boolean;
  youtubePoster: boolean;
  oembedDimensions: boolean;
}>;

export type CmsStoredAssetRole = keyof (typeof cmsStoredAssetRoles)[CmsStoredAssetType];

export const cmsPosterAssetType = "image" as const satisfies CmsStoredAssetType;

type PosterAssetType = {
  [Type in CmsStoredAssetType]: (typeof cmsStoredAssetRoles)[Type]["poster"] extends true ? Type : never
}[CmsStoredAssetType];
type PosterAssetTypeMatchesRole = [typeof cmsPosterAssetType] extends [PosterAssetType]
  ? [PosterAssetType] extends [typeof cmsPosterAssetType] ? true : never
  : never;
const posterAssetTypeMatchesRole: PosterAssetTypeMatchesRole = true;
void posterAssetTypeMatchesRole;

export function cmsStoredAssetRole(assetType: string, role: CmsStoredAssetRole): boolean {
  return (cmsStoredAssetTypes as readonly string[]).includes(assetType) && cmsStoredAssetRoles[assetType as CmsStoredAssetType][role];
}

export const cmsAssetContentPrefixes = [
  ["image/", "image"],
  ["video/", "video"],
  ["audio/", "audio"],
] as const satisfies ReadonlyArray<readonly [string, Exclude<CmsAssetType, "file">]>;

type PrefixedAssetType = (typeof cmsAssetContentPrefixes)[number][1];
type ContentPrefixesCoverAssets = [PrefixedAssetType] extends [Exclude<CmsAssetType, "file">]
  ? [Exclude<CmsAssetType, "file">] extends [PrefixedAssetType] ? true : never
  : never;
const contentPrefixesCoverAssets: ContentPrefixesCoverAssets = true;
void contentPrefixesCoverAssets;
