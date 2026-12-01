import type { CmsAssetDelivery } from "@service/features/cms/contract/asset-delivery.ts";
import {
  assetDirectoryDriverKeys,
  assetProviderKey,
  assetProviderKeys,
  assetProviderUsesStorageCatalog,
  type AssetDirectoryDriverKey,
  type AssetEmbedResourceDriver,
  type AssetProviderKey,
  type AssetResourceDriverEmbedGroup,
  type AssetResourceDriverKey,
  type EmbedProvider,
} from "@service/features/cms/contract/asset-driver.ts";
import { publicStorageFileUrl } from "../../../common/storage/service.ts";
import type { CmsStoredAssetType } from "../value/resource-ref.ts";
import { CmsValidationError, uuid } from "../shared.ts";
import { assetStorageMountKey } from "../site/document.ts";

export {
  assetDirectoryDriver,
  assetDirectoryDriverBrowsesStorage,
  assetDirectoryDriverKeys,
  assetDirectoryDriverUsesVirtualFolders,
  assetProviderEditsLinkCopy,
  assetProviderEmbeds,
  assetProviderHostsRemoteFile,
  assetProviderKey,
  assetProviderKeys,
  assetProviderUsesStorageCatalog,
  assetResourceDriver,
  assetResourceDriverAddress,
  assetResourceDriverCopiesLink,
  assetResourceDriverEmbedGroup,
  assetResourceDriverKeys,
  assetResourceDriverNamesFromCatalog,
  assetResourceDriverPublicFile,
  isNavigableLinkProvider,
  type AssetDirectoryDriverKey,
  type AssetProviderKey,
  type AssetResourceDriverAddress,
  type AssetResourceDriverEmbedGroup,
  type AssetResourceDriverKey,
} from "@service/features/cms/contract/asset-driver.ts";

export type AssetType = CmsStoredAssetType;

export type AssetSourceCapabilities = Readonly<{
  browse: boolean;
  search: boolean;
  uploadResource: boolean;
  createDirectory: boolean;
  renameDirectory: boolean;
  moveDirectory: boolean;
  deleteDirectory: boolean;
  registerResource: boolean;
  editCmsMetadata: boolean;
  renameSourceResource: boolean;
  moveSourceResource: boolean;
  updateSourceDelivery: boolean;
  deleteSourceResource: boolean;
  manageVirtualMembership: boolean;
}>;

export type AssetResourceCapabilities = Readonly<{
  select: boolean;
  editCmsMetadata: boolean;
  moveMembership: boolean;
  removeFromLibrary: boolean;
  renameSourceResource: boolean;
  moveSourceResource: boolean;
  updateSourceDelivery: boolean;
  deleteSourceResource: boolean;
  download: boolean;
  openExternal: boolean;
}>;

export type AssetProviderDefinition = Readonly<{
  key: AssetProviderKey;
  label: string;
  resourceDriverKey: AssetResourceDriverKey;
  defaultDirectoryDriverKey: AssetDirectoryDriverKey;
  allowedDirectoryDriverKeys: readonly AssetDirectoryDriverKey[];
  fixedAssetType?: AssetType;
  resourceIdLabel: string;
  resourceIdPlaceholder: string;
  availabilityPolicy: "authoritative" | "verified" | "unverified";
  sourceCapabilities: AssetSourceCapabilities;
}>;

const storageCapabilities: AssetSourceCapabilities = {
  browse: true,
  search: true,
  uploadResource: true,
  createDirectory: true,
  renameDirectory: true,
  moveDirectory: true,
  deleteDirectory: true,
  registerResource: true,
  editCmsMetadata: true,
  renameSourceResource: true,
  moveSourceResource: true,
  updateSourceDelivery: true,
  deleteSourceResource: true,
  manageVirtualMembership: false,
};

const virtualCapabilities: AssetSourceCapabilities = {
  browse: true,
  search: true,
  uploadResource: false,
  createDirectory: true,
  renameDirectory: true,
  moveDirectory: true,
  deleteDirectory: true,
  registerResource: true,
  editCmsMetadata: true,
  renameSourceResource: false,
  moveSourceResource: false,
  updateSourceDelivery: false,
  deleteSourceResource: false,
  manageVirtualMembership: true,
};

const assetProviderDefinitions = {
  storage: {
    key: "storage",
    label: "Storage",
    resourceDriverKey: "storage-entry",
    defaultDirectoryDriverKey: "storage-directory",
    allowedDirectoryDriverKeys: ["storage-directory"],
    resourceIdLabel: "Storage entry ID",
    resourceIdPlaceholder: "Storage entry UUID",
    availabilityPolicy: "authoritative",
    sourceCapabilities: storageCapabilities,
  },
  "remote-url": remote("remote-url", "External URL", "HTTPS URL", "https://cdn.example.com/resource"),
  "site-link": siteLink(),
  youtube: embed("youtube", "YouTube", "video-embed", "video", "Video ID", "dQw4w9WgXcQ"),
  vimeo: embed("vimeo", "Vimeo", "video-embed", "video", "Video ID", "123456789"),
  spotify: embed("spotify", "Spotify", "audio-embed", "audio", "Resource ID", "episode/abc123"),
  soundcloud: embed("soundcloud", "SoundCloud", "audio-embed", "audio", "Track ID", "12345"),
} satisfies Record<AssetProviderKey, AssetProviderDefinition>;

export const assetProviders: readonly AssetProviderDefinition[] = assetProviderKeys.map((key) => assetProviderDefinitions[key]);

const assetDirectoryDriverDefinitions = {
  "storage-directory": { key: "storage-directory", label: "Storage directories", origin: "provider", writable: true },
  "asset-virtual": { key: "asset-virtual", label: "Asset virtual directories", origin: "asset", writable: true },
} satisfies Record<AssetDirectoryDriverKey, { key: AssetDirectoryDriverKey; label: string; origin: "provider" | "asset"; writable: boolean }>;

export const assetDirectoryDrivers = assetDirectoryDriverKeys.map((key) => assetDirectoryDriverDefinitions[key]);

export function assetDirectoryDriverDefinition(key: AssetDirectoryDriverKey) {
  return assetDirectoryDriverDefinitions[key];
}

export function assetProvider(key: unknown) {
  const value = assetProviders.find((item) => item.key === key);
  if (!value) throw new CmsValidationError(`Unsupported Asset provider: ${String(key)}`);
  return value;
}

export function siteStorageMountKey(_siteId?: string) {
  return assetStorageMountKey;
}

export function siteAssetSources(_siteId?: string) {
  return assetProviders.map((provider, index) => ({
    key: provider.key,
    label: provider.label,
    providerKey: provider.key,
    resourceDriverKey: provider.resourceDriverKey,
    directoryDriverKey: provider.defaultDirectoryDriverKey,
    config: assetProviderUsesStorageCatalog(provider.key) ? { storageKey: "default", mountKey: assetStorageMountKey } : {},
    sortOrder: index,
  }));
}

export function assetResourceCapabilities(
  source: AssetSourceCapabilities,
  input: Readonly<{ registered: boolean; deliverable: boolean; external: boolean }>,
): AssetResourceCapabilities {
  return {
    select: input.deliverable && (input.registered || source.registerResource),
    editCmsMetadata: input.registered && source.editCmsMetadata,
    moveMembership: input.registered && source.manageVirtualMembership,
    removeFromLibrary: input.registered,
    renameSourceResource: source.renameSourceResource,
    moveSourceResource: source.moveSourceResource,
    updateSourceDelivery: source.updateSourceDelivery,
    deleteSourceResource: source.deleteSourceResource,
    download: input.deliverable,
    openExternal: input.external && input.deliverable,
  };
}

function remoteAssetUrl(value: string) {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new CmsValidationError("Remote asset URL is invalid");
  }
  if (url.protocol !== "https:" || url.username || url.password) {
    throw new CmsValidationError("Remote asset URL must use HTTPS without credentials");
  }
  return url.href;
}

function patternedResourceId(providerKey: AssetProviderKey, pattern: RegExp, value: string) {
  if (!pattern.test(value)) throw new CmsValidationError(`Invalid ${providerKey} resource`);
  return value;
}

const resourceIdNormalizers = {
  storage: (value) => uuid(value, "resourceId"),
  "remote-url": remoteAssetUrl,
  "site-link": siteLinkHref,
  youtube: (value) => patternedResourceId("youtube", /^[A-Za-z0-9_-]{1,128}$/, value),
  vimeo: (value) => patternedResourceId("vimeo", /^\d{1,20}$/, value),
  spotify: (value) => patternedResourceId("spotify", /^(album|episode|playlist|show|track)\/[A-Za-z0-9]{1,128}$/, value),
  soundcloud: (value) => patternedResourceId("soundcloud", /^\d{1,20}$/, value),
} satisfies Record<AssetProviderKey, (value: string) => string>;

export function normalizeResourceId(providerKey: string, input: string) {
  const key = assetProviderKey(providerKey);
  const value = key === "site-link" ? input : input.trim();
  return key ? resourceIdNormalizers[key](value) : value;
}

export function editorDeliveryUrl(input: {
  providerKey: string;
  resourceId: string;
  contentType?: string | null;
  visibility?: string | null;
  storageKey?: string | null;
  deliveryPath?: string | null;
  publicStorageBase?: string;
}) {
  if (assetProviderUsesStorageCatalog(input.providerKey)) {
    return input.visibility === "public" && input.storageKey && input.deliveryPath
      ? publicStorageFileUrl(input.publicStorageBase, input.storageKey, input.deliveryPath)
      : "";
  }
  return deliveryFor(input.providerKey, input.resourceId, input.contentType)?.url ?? "";
}

type AssetDelivery =
  | { type: "embed"; provider: AssetProviderKey; url: string }
  | { type: "file"; url: string; contentType?: string };

type AssetDeliveryCover = [AssetDelivery["type"]] extends [CmsAssetDelivery]
  ? [CmsAssetDelivery] extends [AssetDelivery["type"]] ? true : never
  : never;
const assetDeliveryCover: AssetDeliveryCover = true;
void assetDeliveryCover;

function fileDelivery(resourceId: string, contentType?: string | null): AssetDelivery {
  return { type: "file", url: resourceId, ...(contentType ? { contentType } : {}) };
}

const providerDeliveries = {
  storage: undefined,
  "remote-url": fileDelivery,
  "site-link": fileDelivery,
  youtube: (resourceId) => ({ type: "embed" as const, provider: "youtube" as const, url: `https://www.youtube-nocookie.com/embed/${encodeURIComponent(resourceId)}` }),
  vimeo: (resourceId) => ({ type: "embed" as const, provider: "vimeo" as const, url: `https://player.vimeo.com/video/${encodeURIComponent(resourceId)}` }),
  spotify: (resourceId) => ({ type: "embed" as const, provider: "spotify" as const, url: `https://open.spotify.com/embed/${resourceId.replace(/^\//, "")}` }),
  soundcloud: (resourceId) => ({
    type: "embed" as const,
    provider: "soundcloud" as const,
    url: `https://w.soundcloud.com/player/?url=${encodeURIComponent(`https://api.soundcloud.com/tracks/${resourceId}`)}`,
  }),
} satisfies Record<AssetProviderKey, ((resourceId: string, contentType?: string | null) => AssetDelivery) | undefined>;

export function deliveryFor(providerKey: string, resourceId: string, contentType?: string | null) {
  const key = assetProviderKey(providerKey);
  return key ? providerDeliveries[key]?.(resourceId, contentType) : undefined;
}

function siteLinkHref(value: string) {
  if (!isSiteLinkHref(value)) throw new CmsValidationError("Invalid href");
  return value;
}

export function isSiteLinkHref(value: string) {
  if (!value || value !== value.trim() || value.length > 2048 || /[\u0000-\u001f\u007f]/.test(value)) return false;
  if (!/^https:\/\//i.test(value)) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password;
  } catch {
    return false;
  }
}

function siteLink(): AssetProviderDefinition {
  return {
    key: "site-link",
    label: "Link",
    resourceDriverKey: "site-link",
    defaultDirectoryDriverKey: "asset-virtual",
    allowedDirectoryDriverKeys: ["asset-virtual"],
    fixedAssetType: "link",
    resourceIdLabel: "Address",
    resourceIdPlaceholder: "https://example.com/docs",
    availabilityPolicy: "unverified",
    sourceCapabilities: virtualCapabilities,
  };
}

function remote(key: "remote-url", label: string, resourceIdLabel: string, resourceIdPlaceholder: string): AssetProviderDefinition {
  return {
    key,
    label,
    resourceDriverKey: "remote-file",
    defaultDirectoryDriverKey: "asset-virtual",
    allowedDirectoryDriverKeys: ["asset-virtual"],
    resourceIdLabel,
    resourceIdPlaceholder,
    availabilityPolicy: "unverified",
    sourceCapabilities: virtualCapabilities,
  };
}

function embed(
  key: EmbedProvider,
  label: string,
  resourceDriverKey: AssetEmbedResourceDriver,
  fixedAssetType: Exclude<AssetResourceDriverEmbedGroup, "none">,
  resourceIdLabel: string,
  resourceIdPlaceholder: string,
): AssetProviderDefinition {
  return {
    key,
    label,
    resourceDriverKey,
    defaultDirectoryDriverKey: "asset-virtual",
    allowedDirectoryDriverKeys: ["asset-virtual"],
    fixedAssetType,
    resourceIdLabel,
    resourceIdPlaceholder,
    availabilityPolicy: "unverified",
    sourceCapabilities: virtualCapabilities,
  };
}
