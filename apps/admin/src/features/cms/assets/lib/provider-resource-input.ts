import { assetProviderKey, type AssetProviderKey } from "../../contract/asset-driver.ts";
import { t } from "@admin/common/i18n";
import type { CmsBrowserAssetKind } from "./asset-kind.ts";
import type { CmsAssetProvider, CmsAssetResource } from "./asset";

export type ParsedProviderResource = {
  resourceId: string;
  type: CmsAssetResource["assetType"];
};

export function parseProviderResourceInput(
  provider: CmsAssetProvider,
  input: string,
): ParsedProviderResource[] {
  const values = input
    .split(/\r?\n/)
    .map((value) => value.trim())
    .filter(Boolean);
  if (values.length > 1) throw new Error(t("Add one provider resource at a time"));
  const parsed = values.map((value) => ({
    resourceId: parseResourceId(provider.key, value),
    type: provider.fixedAssetType ?? inferRemoteType(value),
  }));
  return parsed.filter(
    (item, index) =>
      parsed.findIndex(
        (candidate) => candidate.resourceId === item.resourceId,
      ) === index,
  );
}

function parseResourceId(providerKey: string, value: string) {
  const key = assetProviderKey(providerKey);
  return key ? resourceIdParsers[key](value) : value;
}

function youtubeId(value: string) {
  if (/^[A-Za-z0-9_-]{1,128}$/.test(value)) return value;
  const url = httpsUrl(value);
  const candidate =
    url.hostname === "youtu.be"
      ? url.pathname.split("/").filter(Boolean)[0]
      : (url.searchParams.get("v") ??
        url.pathname.match(/^\/(?:embed|live|shorts)\/([^/]+)/)?.[1]);
  if (!candidate || !/^[A-Za-z0-9_-]{1,128}$/.test(candidate))
    throw new Error(t("Invalid YouTube resource: {resource}", { resource: value }));
  return candidate;
}

function spotifyId(value: string) {
  const uri = value.match(
    /^spotify:(album|episode|playlist|show|track):([A-Za-z0-9]{1,128})$/,
  );
  if (uri) return `${uri[1]}/${uri[2]}`;
  if (/^(album|episode|playlist|show|track)\/[A-Za-z0-9]{1,128}$/.test(value))
    return value;
  const url = httpsUrl(value);
  const parts = url.pathname.split("/").filter(Boolean);
  const candidate = parts.slice(-2).join("/");
  if (
    !/^(album|episode|playlist|show|track)\/[A-Za-z0-9]{1,128}$/.test(candidate)
  )
    throw new Error(t("Invalid Spotify resource: {resource}", { resource: value }));
  return candidate;
}

function soundCloudId(value: string) {
  if (/^\d{1,20}$/.test(value)) return value;
  const url = httpsUrl(value);
  const nested = url.searchParams.get("url");
  const candidate = (nested ? new URL(nested).pathname : url.pathname)
    .split("/")
    .filter(Boolean)
    .at(-1);
  if (!candidate || !/^\d{1,20}$/.test(candidate))
    throw new Error(t("SoundCloud currently requires a numeric Track ID or API track URL"));
  return candidate;
}

function lastPathSegment(value: string, pattern: RegExp) {
  if (pattern.test(value)) return value;
  const candidate = httpsUrl(value).pathname.split("/").filter(Boolean).at(-1);
  if (!candidate || !pattern.test(candidate))
    throw new Error(t("Invalid provider resource: {resource}", { resource: value }));
  return candidate;
}

function requireHttps(value: string) {
  return httpsUrl(value).href;
}

const resourceIdParsers = {
  storage: (value) => value,
  "remote-url": requireHttps,
  "site-link": (value) => value,
  youtube: youtubeId,
  vimeo: (value) => lastPathSegment(value, /^\d{1,20}$/),
  spotify: spotifyId,
  soundcloud: soundCloudId,
} satisfies Record<AssetProviderKey, (value: string) => string>;

function httpsUrl(value: string) {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(t("Invalid resource URL: {resource}", { resource: value }));
  }
  if (url.protocol !== "https:" || url.username || url.password)
    throw new Error(t("Resource URL must be HTTPS: {resource}", { resource: value }));
  return url;
}

const remoteAssetExtensions = {
  image: ["avif", "gif", "jpg", "jpeg", "png", "svg", "webp"],
  audio: ["m4a", "mp3", "ogg", "wav"],
  video: ["m4v", "mov", "mp4", "ogv", "webm"],
} as const satisfies Record<Exclude<CmsBrowserAssetKind, "file" | "link">, readonly string[]>;

const remoteAssetTypeByExtension = new Map<string, Exclude<CmsBrowserAssetKind, "file" | "link">>(
  (Object.entries(remoteAssetExtensions) as Array<[Exclude<CmsBrowserAssetKind, "file" | "link">, readonly string[]]>).flatMap(([kind, extensions]) => extensions.map((extension) => [extension, kind])),
);

function inferRemoteType(value: string): CmsAssetResource["assetType"] {
  const path = new URL(requireHttps(value)).pathname.toLowerCase();
  const dot = path.lastIndexOf(".");
  const extension = dot >= 0 ? path.slice(dot + 1) : "";
  return remoteAssetTypeByExtension.get(extension) ?? "file";
}
