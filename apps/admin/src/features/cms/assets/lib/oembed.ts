import { assetProviderKey, type AssetProviderKey } from "../../contract/asset-driver.ts";

// Client-side oEmbed lookup used only to pre-fill defaults (width/height/thumbnail) when an
// admin adds a third-party embed resource. This intentionally lives in Admin: the providers'
// oEmbed endpoints support CORS for anonymous GET requests, so a static SPA can call them
// directly without a Function-side outbound dependency. Failures are always non-fatal; the
// admin can still fill width/height/poster manually afterwards.

export type ProviderOEmbed = Readonly<{
  width?: number;
  height?: number;
  thumbnailUrl?: string;
}>;

const endpoints = {
  storage: undefined,
  "remote-url": undefined,
  "site-link": undefined,
  youtube: (url: string) =>
    `https://www.youtube.com/oembed?format=json&maxwidth=1280&url=${encodeURIComponent(url)}`,
  vimeo: (url: string) => `https://vimeo.com/api/oembed.json?url=${encodeURIComponent(url)}`,
  spotify: (url: string) => `https://open.spotify.com/oembed?url=${encodeURIComponent(url)}`,
  soundcloud: (url: string) =>
    `https://soundcloud.com/oembed?format=json&url=${encodeURIComponent(url)}`,
} satisfies Record<AssetProviderKey, ((url: string) => string) | undefined>;

const oEmbedPageUrls = {
  storage: undefined,
  "remote-url": undefined,
  "site-link": undefined,
  youtube: (resourceId: string) => `https://www.youtube.com/watch?v=${resourceId}`,
  vimeo: (resourceId: string) => `https://vimeo.com/${resourceId}`,
  spotify: (resourceId: string) => `https://open.spotify.com/${resourceId}`,
  // SoundCloud resourceId is a bare numeric track id; without the original share URL there is
  // no way to reconstruct the page URL that its oEmbed endpoint requires.
  soundcloud: undefined,
} satisfies Record<AssetProviderKey, ((resourceId: string) => string) | undefined>;

function canonicalResourceUrl(
  providerKey: string,
  resourceId: string,
  rawInput: string,
): string | undefined {
  if (/^https:\/\//.test(rawInput)) return rawInput;
  const key = assetProviderKey(providerKey);
  return key ? oEmbedPageUrls[key]?.(resourceId) : undefined;
}

/** Width and height are stored as integers. A fractional oEmbed size is omitted so the resource can still be added. */
export function cmsAssetOEmbedDimensions(value: ProviderOEmbed | null | undefined) {
  const width = value?.width;
  const height = value?.height;
  if (
    typeof width !== "number" ||
    typeof height !== "number" ||
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width < 1 ||
    height < 1
  ) {
    return {};
  }
  return { width, height };
}

export async function fetchProviderOEmbed(
  providerKey: string,
  resourceId: string,
  rawInput: string,
): Promise<ProviderOEmbed | null> {
  const provider = assetProviderKey(providerKey);
  const buildEndpoint = provider ? endpoints[provider] : undefined;
  if (!buildEndpoint) return null;
  const resourceUrl = canonicalResourceUrl(providerKey, resourceId, rawInput);
  if (!resourceUrl) return null;
  try {
    const response = await fetch(buildEndpoint(resourceUrl), {
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) return null;
    const data: unknown = await response.json();
    if (typeof data !== "object" || data === null) return null;
    const record = data as Record<string, unknown>;
    const width = typeof record.width === "number" ? record.width : undefined;
    const height =
      typeof record.height === "number" ? record.height : undefined;
    const thumbnailUrl =
      typeof record.thumbnail_url === "string"
        ? record.thumbnail_url
        : undefined;
    return { width, height, thumbnailUrl };
  } catch {
    return null;
  }
}
