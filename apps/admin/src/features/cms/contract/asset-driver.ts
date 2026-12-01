export const assetResourceDriverKeys = ["storage-entry", "remote-file", "site-link", "video-embed", "audio-embed", "provider-resource"] as const;
export type AssetResourceDriverKey = (typeof assetResourceDriverKeys)[number];
export const assetDirectoryDriverKeys = ["storage-directory", "asset-virtual"] as const;
export type AssetDirectoryDriverKey = (typeof assetDirectoryDriverKeys)[number];
export const assetProviderKeys = ["storage", "remote-url", "site-link", "youtube", "vimeo", "spotify", "soundcloud"] as const;
export type AssetProviderKey = (typeof assetProviderKeys)[number];

export function assetResourceDriver(value: unknown): AssetResourceDriverKey | undefined {
  return typeof value === "string" && (assetResourceDriverKeys as readonly string[]).includes(value) ? value as AssetResourceDriverKey : undefined;
}

export function assetDirectoryDriver(value: unknown): AssetDirectoryDriverKey | undefined {
  return typeof value === "string" && (assetDirectoryDriverKeys as readonly string[]).includes(value) ? value as AssetDirectoryDriverKey : undefined;
}

export function assetProviderKey(value: unknown): AssetProviderKey | undefined {
  return typeof value === "string" && (assetProviderKeys as readonly string[]).includes(value) ? value as AssetProviderKey : undefined;
}

const resourceDriverFacts = {
  "storage-entry": { address: "storage", namesFromCatalog: true, publicFile: true, copiesLink: false, embedGroup: "none" },
  "remote-file": { address: "resource", namesFromCatalog: false, publicFile: true, copiesLink: false, embedGroup: "none" },
  "site-link": { address: "delivery", namesFromCatalog: false, publicFile: false, copiesLink: true, embedGroup: "none" },
  "video-embed": { address: "delivery", namesFromCatalog: false, publicFile: false, copiesLink: false, embedGroup: "video" },
  "audio-embed": { address: "delivery", namesFromCatalog: false, publicFile: false, copiesLink: false, embedGroup: "audio" },
  "provider-resource": { address: "delivery", namesFromCatalog: false, publicFile: false, copiesLink: false, embedGroup: "none" },
} as const satisfies Record<AssetResourceDriverKey, {
  address: "storage" | "resource" | "delivery";
  namesFromCatalog: boolean;
  publicFile: boolean;
  copiesLink: boolean;
  embedGroup: "audio" | "video" | "none";
}>;

export type AssetResourceDriverAddress = (typeof resourceDriverFacts)[AssetResourceDriverKey]["address"];
export type AssetResourceDriverEmbedGroup = (typeof resourceDriverFacts)[AssetResourceDriverKey]["embedGroup"];
export type AssetPublicFileDriver = { [K in AssetResourceDriverKey]: (typeof resourceDriverFacts)[K]["publicFile"] extends true ? K : never }[AssetResourceDriverKey];

const directoryDriverFacts = {
  "storage-directory": { browsesStorage: true, virtualFolders: false },
  "asset-virtual": { browsesStorage: false, virtualFolders: true },
} as const satisfies Record<AssetDirectoryDriverKey, { browsesStorage: boolean; virtualFolders: boolean }>;

const providerFacts = {
  storage: { navigable: true, usesStorageCatalog: true, editsLinkCopy: false, hostsRemoteFile: false, embeds: false },
  "remote-url": { navigable: true, usesStorageCatalog: false, editsLinkCopy: false, hostsRemoteFile: true, embeds: false },
  "site-link": { navigable: true, usesStorageCatalog: false, editsLinkCopy: true, hostsRemoteFile: false, embeds: false },
  youtube: { navigable: true, usesStorageCatalog: false, editsLinkCopy: false, hostsRemoteFile: false, embeds: true },
  vimeo: { navigable: true, usesStorageCatalog: false, editsLinkCopy: false, hostsRemoteFile: false, embeds: true },
  spotify: { navigable: true, usesStorageCatalog: false, editsLinkCopy: false, hostsRemoteFile: false, embeds: true },
  soundcloud: { navigable: true, usesStorageCatalog: false, editsLinkCopy: false, hostsRemoteFile: false, embeds: true },
} satisfies Record<AssetProviderKey, { navigable: boolean; usesStorageCatalog: boolean; editsLinkCopy: boolean; hostsRemoteFile: boolean; embeds: boolean }>;

export function assetResourceDriverAddress(driver: string): AssetResourceDriverAddress | "none" {
  const key = assetResourceDriver(driver);
  return key ? resourceDriverFacts[key].address : "none";
}

export function assetResourceDriverNamesFromCatalog(driver: string) {
  const key = assetResourceDriver(driver);
  return key ? resourceDriverFacts[key].namesFromCatalog : false;
}

export function assetResourceDriverPublicFile(driver: string): AssetPublicFileDriver | undefined {
  const key = assetResourceDriver(driver);
  if (!key || !resourceDriverFacts[key].publicFile) return undefined;
  return key as AssetPublicFileDriver;
}

export function assetResourceDriverCopiesLink(driver: string) {
  const key = assetResourceDriver(driver);
  return key ? resourceDriverFacts[key].copiesLink : false;
}

export function assetResourceDriverEmbedGroup(driver: string): AssetResourceDriverEmbedGroup | "none" {
  const key = assetResourceDriver(driver);
  return key ? resourceDriverFacts[key].embedGroup : "none";
}

export function assetDirectoryDriverBrowsesStorage(driver: string) {
  const key = assetDirectoryDriver(driver);
  return key ? directoryDriverFacts[key].browsesStorage : false;
}

export function assetDirectoryDriverUsesVirtualFolders(driver: string) {
  const key = assetDirectoryDriver(driver);
  return key ? directoryDriverFacts[key].virtualFolders : false;
}

export function isNavigableLinkProvider(providerKey: string) {
  const key = assetProviderKey(providerKey);
  return key ? providerFacts[key].navigable : false;
}

export function assetProviderUsesStorageCatalog(providerKey: string) {
  const key = assetProviderKey(providerKey);
  return key ? providerFacts[key].usesStorageCatalog : false;
}

export function assetProviderEditsLinkCopy(providerKey: string) {
  const key = assetProviderKey(providerKey);
  return key ? providerFacts[key].editsLinkCopy : false;
}

export function assetProviderHostsRemoteFile(providerKey: string) {
  const key = assetProviderKey(providerKey);
  return key ? providerFacts[key].hostsRemoteFile : false;
}

export function assetProviderEmbeds(providerKey: string) {
  const key = assetProviderKey(providerKey);
  return key ? providerFacts[key].embeds : false;
}

export type EmbedProvider = { [K in AssetProviderKey]: (typeof providerFacts)[K]["embeds"] extends true ? K : never }[AssetProviderKey];
export type AssetEmbedResourceDriver = { [K in AssetResourceDriverKey]: (typeof resourceDriverFacts)[K]["embedGroup"] extends "none" ? never : K }[AssetResourceDriverKey];
type EmbedUrlFact = {
  hosts: readonly string[];
  path: RegExp;
  query: "empty" | { name: string; pattern: RegExp };
};

const embedUrlFacts = {
  youtube: { hosts: ["www.youtube.com", "www.youtube-nocookie.com"], path: /^\/embed\/[A-Za-z0-9_-]{1,128}$/, query: "empty" },
  vimeo: { hosts: ["player.vimeo.com"], path: /^\/video\/\d{1,20}$/, query: "empty" },
  spotify: { hosts: ["open.spotify.com"], path: /^\/embed\/(?:album|episode|playlist|show|track)\/[A-Za-z0-9]{1,128}$/, query: "empty" },
  soundcloud: { hosts: ["w.soundcloud.com"], path: /^\/player\/$/, query: { name: "url", pattern: /^https:\/\/api\.soundcloud\.com\/tracks\/\d{1,20}$/ } },
} satisfies Record<EmbedProvider, EmbedUrlFact>;

function embedUrlMatches(fact: EmbedUrlFact, url: URL) {
  if (!(fact.hosts as readonly string[]).includes(url.hostname) || !fact.path.test(url.pathname)) return false;
  if (fact.query === "empty") return url.search === "";
  const params = [...url.searchParams];
  const pair = params[0];
  return params.length === 1 && pair?.[0] === fact.query.name && fact.query.pattern.test(pair[1]);
}

export function isCmsEmbedUrl(value: string) {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.hash) return false;
  return (Object.keys(embedUrlFacts) as EmbedProvider[]).some((key) => embedUrlMatches(embedUrlFacts[key], url));
}
