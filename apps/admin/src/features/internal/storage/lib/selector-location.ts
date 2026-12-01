const storageKey = "sitenera-admin-storage-selector";

export type StorageSelectorLocation = {
  mountKey: string;
  directory: string | null;
};

type KeyValueStorage = Pick<Storage, "getItem" | "setItem">;

export function readStorageSelectorLocation(
  storage: KeyValueStorage | undefined = browserStorage(),
): StorageSelectorLocation | undefined {
  if (!storage) return undefined;
  try {
    return parseStorageSelectorLocation(storage.getItem(storageKey));
  } catch {
    return undefined;
  }
}

export function writeStorageSelectorLocation(
  location: StorageSelectorLocation,
  storage: KeyValueStorage | undefined = browserStorage(),
) {
  if (!storage) return;
  const parsed = parseStorageSelectorLocation(JSON.stringify(location));
  if (!parsed) return;
  try {
    storage.setItem(storageKey, JSON.stringify(parsed));
  } catch {
  }
}

export function storageSelectorInitialLocation(
  lockedMount: string | undefined,
  remembered: StorageSelectorLocation | undefined,
  fallbackMount: string,
): StorageSelectorLocation {
  if (lockedMount) {
    return {
      mountKey: lockedMount,
      directory: remembered?.mountKey === lockedMount ? remembered.directory : null,
    };
  }
  return {
    mountKey: remembered?.mountKey ?? fallbackMount,
    directory: remembered?.directory ?? null,
  };
}

export function storageSelectorDropsMount(
  listed: readonly string[],
  activeMountKey: string,
  fetching: boolean,
) {
  if (fetching || listed.length === 0) return false;
  return !listed.includes(activeMountKey);
}

export function parseStorageSelectorLocation(value: string | null): StorageSelectorLocation | undefined {
  if (!value) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return undefined;
  }
  if (!parsed || typeof parsed !== "object") return undefined;
  const record = parsed as { mountKey?: unknown; directory?: unknown };
  const mountKey = mountKeyValue(record.mountKey);
  if (!mountKey) return undefined;
  const directory = record.directory === null || record.directory === undefined
    ? null
    : directoryPath(record.directory);
  if (directory === undefined) return undefined;
  return { mountKey, directory };
}

function directoryPath(value: unknown) {
  if (typeof value !== "string") return undefined;
  const directory = value.trim();
  if (!directory || directory === "/") return null;
  if (directory.length > 2048 || /[\u0000-\u001f]/.test(directory)) return undefined;
  const parts = directory.split("/");
  if (parts.some((part, index) => part === "." || part === ".." || (index > 0 && !part))) return undefined;
  return directory;
}

function mountKeyValue(value: unknown) {
  const mountKey = token(value, 128);
  if (!mountKey || mountKey === "." || mountKey === ".." || mountKey.includes("/") || mountKey.includes("\\")) return undefined;
  return mountKey;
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
