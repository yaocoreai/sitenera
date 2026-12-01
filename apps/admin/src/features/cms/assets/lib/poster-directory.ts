import { assetProviderKey, type AssetProviderKey } from "../../contract/asset-driver.ts";
import { cmsBrowserAssetKindRole } from "./asset-kind.ts";

export type PosterDirectory = Readonly<{
  id: string;
  parentId?: string | null;
  name: string;
}>;

export type PosterCandidate = Readonly<{
  extensionId?: string;
  revision?: number;
  resourceId?: string;
  assetType?: string;
  extensionStatus?: string;
  directoryIds?: readonly string[];
}>;

const posterProviderFacts = {
  storage: undefined,
  "remote-url": undefined,
  "site-link": undefined,
  youtube: {
    directory: "YouTube",
    host: (host: string) => host === "img.youtube.com" || host === "ytimg.com" || host.endsWith(".ytimg.com"),
    keywords: ["ytimg.com", "img.youtube.com"],
  },
  vimeo: {
    directory: "Vimeo",
    host: (host: string) => host === "vimeocdn.com" || host.endsWith(".vimeocdn.com"),
    keywords: ["vimeocdn.com"],
  },
  spotify: {
    directory: "Spotify",
    host: (host: string) => host === "scdn.co" || host.endsWith(".scdn.co"),
    keywords: ["scdn.co"],
  },
  soundcloud: {
    directory: "SoundCloud",
    host: (host: string) => host === "sndcdn.com" || host.endsWith(".sndcdn.com"),
    keywords: ["sndcdn.com"],
  },
} satisfies Record<AssetProviderKey, {
  directory: string;
  host: (host: string) => boolean;
  keywords: readonly string[];
} | undefined>;

function posterProviderFact(providerKey: string) {
  const key = assetProviderKey(providerKey);
  return key ? posterProviderFacts[key] : undefined;
}

export function posterDirectoryName(providerKey: string) {
  return posterProviderFact(providerKey)?.directory ?? "";
}

export function posterLooseKeywords(providerKey: string) {
  return posterProviderFact(providerKey)?.keywords ?? [];
}

function isKnownPosterHost(host: string) {
  const normalized = host.toLowerCase();
  return Object.values(posterProviderFacts).some((fact) => fact?.host(normalized) ?? false);
}

export function canonicalPosterResourceUrl(value: string) {
  try {
    const url = new URL(value.trim());
    if (url.protocol !== "https:" || url.username || url.password) return undefined;
    if (isKnownPosterHost(url.hostname)) {
      url.search = "";
      url.hash = "";
    }
    return url.href;
  } catch {
    return undefined;
  }
}

export function samePosterResource(left: string, right: string) {
  const canonicalLeft = canonicalPosterResourceUrl(left);
  const canonicalRight = canonicalPosterResourceUrl(right);
  if (canonicalLeft && canonicalRight) return canonicalLeft === canonicalRight;
  return left.trim().toLowerCase() === right.trim().toLowerCase();
}

export function posterLookupKeyword(thumbnailUrl: string) {
  const canonical = canonicalPosterResourceUrl(thumbnailUrl) ?? thumbnailUrl.trim();
  if (canonical.length <= 255) return canonical;
  try {
    const path = new URL(canonical).pathname;
    if (path.length > 1 && path.length <= 255) return path;
  } catch {
    /* The raw value is not a URL; the clipped keyword is only a search hint. */
  }
  return canonical.slice(0, 255);
}

export function findRootDirectoryId(
  directories: readonly PosterDirectory[],
  name: string,
): string | undefined {
  const wanted = name.trim().toLowerCase();
  if (!wanted) return undefined;
  return directories.find(
    (item) =>
      (item.parentId ?? null) === null &&
      item.name.trim().toLowerCase() === wanted,
  )?.id;
}

export function isProviderPosterUrl(providerKey: string, resourceId: string) {
  let url: URL;
  try {
    url = new URL(resourceId);
  } catch {
    return false;
  }
  if (url.protocol !== "https:") return false;
  return posterProviderFact(providerKey)?.host(url.hostname.toLowerCase()) ?? false;
}

export function chooseExistingPoster(
  items: readonly PosterCandidate[],
  thumbnailUrl: string,
  directoryId?: string,
) {
  const matches = items.filter(
    (item) =>
      item.extensionId &&
      cmsBrowserAssetKindRole(item.assetType ?? "", "poster") &&
      item.extensionStatus !== "inactive" &&
      item.resourceId !== undefined &&
      samePosterResource(item.resourceId, thumbnailUrl),
  );
  return (
    (directoryId
      ? matches.find((item) => item.directoryIds?.includes(directoryId))
      : undefined) ??
    matches.find((item) => !item.directoryIds?.length) ??
    matches[0]
  );
}

/** Copies of one thumbnail that sit at the root or in the provider folder. */
export function posterDuplicateExtras(
  items: readonly PosterCandidate[],
  directoryId?: string,
) {
  const groups = new Map<string, PosterCandidate[]>();
  for (const item of items) {
    if (!item.extensionId || !item.resourceId || !cmsBrowserAssetKindRole(item.assetType ?? "", "poster")) continue;
    if (item.extensionStatus === "inactive") continue;
    const key = canonicalPosterResourceUrl(item.resourceId);
    if (!key) continue;
    const group = groups.get(key) ?? [];
    group.push(item);
    groups.set(key, group);
  }
  const duplicates: Array<{ keeper: PosterCandidate; extras: PosterCandidate[] }> = [];
  for (const [key, group] of groups) {
    const scoped = group.filter((item) => {
      const folders = item.directoryIds ?? [];
      return !folders.length || Boolean(directoryId && folders.includes(directoryId));
    });
    if (scoped.length < 2) continue;
    const keeper = chooseExistingPoster(scoped, key, directoryId);
    if (!keeper?.extensionId) continue;
    const extras = scoped.filter((item) => item.extensionId !== keeper.extensionId);
    if (extras.length) duplicates.push({ keeper, extras });
  }
  return duplicates;
}

export function looseProviderPosters(
  items: readonly PosterCandidate[],
  providerKey: string,
) {
  return items.filter(
    (item) =>
      item.extensionId &&
      item.revision &&
      cmsBrowserAssetKindRole(item.assetType ?? "", "poster") &&
      item.extensionStatus !== "inactive" &&
      !item.directoryIds?.length &&
      item.resourceId &&
      isProviderPosterUrl(providerKey, item.resourceId),
  );
}
