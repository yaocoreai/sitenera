const storageKey = "sitenera-admin-asset-selector";

export type CmsAssetSelectorLocation = {
  providerKey: string;
  directoryId?: string;
  directory?: string;
};

type KeyValueStorage = Pick<Storage, "getItem" | "setItem">;
type StoredPlaces = Record<string, CmsAssetSelectorLocation>;

export function readCmsAssetSelectorLocation(
  siteId: string,
  storage: KeyValueStorage | undefined = browserStorage(),
): CmsAssetSelectorLocation | undefined {
  if (!storage || !siteToken(siteId)) return undefined;
  try {
    return parseStoredPlaces(storage.getItem(storageKey))[siteId];
  } catch {
    return undefined;
  }
}

export function initialCmsAssetSelectorLocation(
  siteId: string,
  defaultProviderKey?: string,
  storage?: KeyValueStorage,
): CmsAssetSelectorLocation {
  if (defaultProviderKey) return { providerKey: defaultProviderKey };
  return readCmsAssetSelectorLocation(siteId, storage) ?? { providerKey: "" };
}

export function writeCmsAssetSelectorLocation(
  siteId: string,
  location: CmsAssetSelectorLocation,
  storage: KeyValueStorage | undefined = browserStorage(),
) {
  if (!storage || !siteToken(siteId)) return;
  const place = parsePlace(location);
  if (!place) return;
  try {
    const places = parseStoredPlaces(storage.getItem(storageKey));
    places[siteId] = place;
    storage.setItem(storageKey, JSON.stringify(places));
  } catch {
  }
}

export function resolveCmsAssetSelectorPlace<T extends { providerKey?: string }>(
  sources: readonly T[],
  input: CmsAssetSelectorLocation,
) {
  const placed = input.providerKey
    ? sources.find((item) => item.providerKey === input.providerKey)
    : undefined;
  return {
    source: placed ?? sources[0],
    directoryId: placed ? input.directoryId : undefined,
    directory: placed ? input.directory : undefined,
  };
}

function parseStoredPlaces(value: string | null): StoredPlaces {
  if (!value) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return {};
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
  const places: StoredPlaces = {};
  for (const [siteId, place] of Object.entries(parsed)) {
    if (!siteToken(siteId)) continue;
    const location = parsePlace(place);
    if (location) places[siteId] = location;
  }
  return places;
}

function parsePlace(value: unknown): CmsAssetSelectorLocation | undefined {
  if (!value || typeof value !== "object") return undefined;
  const record = value as { providerKey?: unknown; directoryId?: unknown; directory?: unknown };
  const providerKey = token(record.providerKey, 128);
  if (!providerKey) return undefined;
  const directoryId = record.directoryId === undefined ? undefined : token(record.directoryId, 128);
  const directory = record.directory === undefined ? undefined : directoryPath(record.directory);
  if (record.directoryId !== undefined && !directoryId) return undefined;
  if (record.directory !== undefined && directory === undefined) return undefined;
  return {
    providerKey,
    ...(directoryId ? { directoryId } : {}),
    ...(directory ? { directory } : {}),
  };
}

function directoryPath(value: unknown) {
  const directory = token(value, 2048);
  if (!directory || directory === "/") return undefined;
  const parts = directory.split("/");
  if (parts.some((part, index) => part === "." || part === ".." || (index > 0 && !part))) return undefined;
  return directory;
}

function siteToken(value: string) {
  return token(value, 128);
}

function token(value: unknown, max: number) {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  if (!text || text.length > max || /[\u0000-\u001f]/.test(text)) return undefined;
  return text;
}

function browserStorage(): KeyValueStorage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}
