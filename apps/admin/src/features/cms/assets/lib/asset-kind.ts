import { cmsAssetContentPrefixes, cmsStoredAssetRole } from "../../contract/asset-role.ts";
import type { CmsStoredAssetType } from "../../contract/asset-type.ts";
import { msg } from "@admin/common/i18n";

const assetKindLabels = {
  file: msg("File"),
  image: msg("Image"),
  audio: msg("Audio"),
  video: msg("Video"),
  link: "link",
} as const satisfies Record<CmsStoredAssetType, string>;

export type CmsBrowserAssetKind = keyof typeof assetKindLabels;

export function cmsBrowserAssetKindRole(type: string, role: "poster" | "youtubePoster"): boolean {
  return cmsStoredAssetRole(type, role);
}

export function cmsBrowserAssetKindFromContentType(contentType: string): Exclude<CmsBrowserAssetKind, "link"> {
  for (const [prefix, kind] of cmsAssetContentPrefixes) {
    if (contentType.startsWith(prefix)) return kind;
  }
  return "file";
}

export function cmsBrowserAssetKindLabel(type: string): string {
  return Object.hasOwn(assetKindLabels, type) ? assetKindLabels[type as CmsBrowserAssetKind] : type;
}

export function cmsAssetAcceptsOEmbedDimensions(type: string): boolean {
  return cmsStoredAssetRole(type, "oembedDimensions");
}
