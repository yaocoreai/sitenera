export const DEFAULT_STORAGE_DIRECTORY = "/" as const;

export function normalizeDirectoryPath(directory: string | null | undefined) {
  const normalized = directory?.trim();

  if (!normalized || normalized === "/") {
    return DEFAULT_STORAGE_DIRECTORY;
  }

  return normalized.startsWith("/") ? normalized : `/${normalized}`;
}

export function toStorageRequestDirectory(
  directory: string | null | undefined,
) {
  const normalized = normalizeDirectoryPath(directory);
  return normalized === DEFAULT_STORAGE_DIRECTORY ? undefined : normalized;
}

export function toStorageLogicalPath(directory: string | null | undefined) {
  const normalized = normalizeDirectoryPath(directory);
  return normalized === DEFAULT_STORAGE_DIRECTORY ? "" : normalized.slice(1);
}

export function getParentDirectoryPath(directory: string | null | undefined) {
  const normalized = normalizeDirectoryPath(directory);

  if (normalized === DEFAULT_STORAGE_DIRECTORY) {
    return null;
  }

  const segments = normalized.split("/").filter(Boolean);
  segments.pop();

  return segments.length > 0
    ? `/${segments.join("/")}`
    : DEFAULT_STORAGE_DIRECTORY;
}

export function getDirectoryName(directory: string) {
  const normalized = normalizeDirectoryPath(directory);

  if (normalized === DEFAULT_STORAGE_DIRECTORY) {
    return "/";
  }

  return normalized.split("/").filter(Boolean).at(-1) ?? normalized;
}

export function joinDirectoryPath(
  parentDirectory: string | null | undefined,
  name: string,
) {
  const normalizedParent = normalizeDirectoryPath(parentDirectory);
  const normalizedName = name.trim().replace(/^\/+|\/+$/g, "");

  if (!normalizedName) {
    return normalizedParent;
  }

  return normalizedParent === DEFAULT_STORAGE_DIRECTORY
    ? `/${normalizedName}`
    : `${normalizedParent}/${normalizedName}`;
}
