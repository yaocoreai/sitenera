import { assetProviderKey, type AssetProviderKey } from "../../contract/asset-driver.ts";
import { cmsBrowserAssetKindRole } from "./asset-kind.ts";
import { canonicalPosterResourceUrl } from "./poster-directory.ts";

const youtubeId = /^[A-Za-z0-9_-]{1,128}$/;

export type YoutubePosterTarget = Readonly<{
  extensionId?: string;
  revision?: number;
  resourceId?: string;
  assetType?: string;
  posterExtensionId?: string | null;
}>;

export function missingYoutubePosterTargets(items: readonly YoutubePosterTarget[]) {
  return items.filter(
    (item) =>
      cmsBrowserAssetKindRole(item.assetType ?? "", "youtubePoster") &&
      typeof item.extensionId === "string" &&
      typeof item.revision === "number" &&
      item.revision >= 1 &&
      !item.posterExtensionId &&
      typeof item.resourceId === "string" &&
      youtubeId.test(item.resourceId),
  );
}

const providerPosterFallbacks = {
  storage: undefined,
  "remote-url": undefined,
  "site-link": undefined,
  youtube: (resourceId: string) => youtubeId.test(resourceId) ? `https://i.ytimg.com/vi/${resourceId}/hqdefault.jpg` : undefined,
  vimeo: undefined,
  spotify: undefined,
  soundcloud: undefined,
} satisfies Record<AssetProviderKey, ((resourceId: string) => string | undefined) | undefined>;

const deliveryResourceIds = {
  storage: undefined,
  "remote-url": undefined,
  "site-link": undefined,
  youtube: youtubeResourceIdFromDeliveryUrl,
  vimeo: undefined,
  spotify: undefined,
  soundcloud: undefined,
} satisfies Record<AssetProviderKey, ((url: string | undefined) => string | undefined) | undefined>;

export function cmsAssetDeliveryResourceId(provider: string | undefined, url: string | undefined) {
  const key = assetProviderKey(provider ?? "");
  return key ? deliveryResourceIds[key]?.(url) : undefined;
}

export function providerAttachesMissingPosters(providerKey: string) {
  const key = assetProviderKey(providerKey);
  return Boolean(key && providerPosterFallbacks[key]);
}

function providerPosterFallback(providerKey: string, resourceId: string) {
  const key = assetProviderKey(providerKey);
  return key ? providerPosterFallbacks[key]?.(resourceId) : undefined;
}

export function providerPosterSourceUrl(
  providerKey: string,
  resourceId: string,
  thumbnailUrl?: string,
) {
  const thumbnail = thumbnailUrl ? canonicalPosterResourceUrl(thumbnailUrl) : undefined;
  if (thumbnail) return thumbnail;
  return providerPosterFallback(providerKey, resourceId);
}

/** YouTube id carried by resolve embed URLs, when resourceId is absent. */
export function youtubeResourceIdFromDeliveryUrl(url: string | undefined) {
  if (!url) return undefined;
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    if (
      host !== "www.youtube-nocookie.com" &&
      host !== "youtube-nocookie.com" &&
      host !== "www.youtube.com" &&
      host !== "youtube.com"
    ) {
      return undefined;
    }
    const parts = parsed.pathname.split("/");
    const marker = parts.lastIndexOf("embed");
    const id = decodeURIComponent(marker >= 0 ? (parts[marker + 1] ?? "") : "");
    return youtubeId.test(id) ? id : undefined;
  } catch {
    return undefined;
  }
}

export function cmsAssetCardImageUrl(resource: {
  poster?: { url?: string } | null;
  posterExtensionId?: string | null;
  providerKey?: string;
  assetType?: string;
  resourceId?: string;
}) {
  const stored = resource.poster?.url?.trim();
  if (stored) return stored;
  if (resource.resourceId && cmsBrowserAssetKindRole(resource.assetType ?? "", "youtubePoster")) {
    return providerPosterFallback(resource.providerKey ?? "", resource.resourceId);
  }
  return undefined;
}

export function cmsAssetColumnThumbnail(asset: {
  type?: string;
  url?: string;
  provider?: string;
  resourceId?: string;
  posterExtensionId?: string | null;
  poster?: { url?: string } | null;
}) {
  const card = cmsAssetCardImageUrl({
    poster: asset.poster,
    posterExtensionId: asset.posterExtensionId,
    providerKey: asset.provider,
    assetType: asset.type,
    resourceId: asset.resourceId ?? cmsAssetDeliveryResourceId(asset.provider, asset.url),
  });
  return card || (cmsBrowserAssetKindRole(asset.type ?? "", "poster") ? asset.url : undefined);
}
