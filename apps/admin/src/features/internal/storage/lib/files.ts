import { format } from "date-fns";
import { SERVICE_ORIGIN } from "@admin/api/http/origin";
import type { StorageCatalogEntryPayload, StorageVisibility } from "@admin/api/modules/storage";
import { t, msg } from "@admin/common/i18n";
import { mimeTypeEssence } from "@admin/common/utils/mime";

export type { StorageCatalogEntryPayload, StorageVisibility };

export { mimeTypeEssence };

import {
  DEFAULT_STORAGE_DIRECTORY,
  getDirectoryName,
  getParentDirectoryPath,
  joinDirectoryPath,
  normalizeDirectoryPath,
  toStorageLogicalPath,
  toStorageRequestDirectory,
} from "./directory-path";

export {
  DEFAULT_STORAGE_DIRECTORY,
  getDirectoryName,
  getParentDirectoryPath,
  joinDirectoryPath,
  normalizeDirectoryPath,
  toStorageLogicalPath,
  toStorageRequestDirectory,
};
export const DEFAULT_STORAGE_MOUNT_KEY = "public" as const;
export const FOLDER_MARKER_FILE_NAME = ".platform-folder" as const;

export type FileFolderNode = {
  id: string;
  name: string;
  path: string;
  parentId: string | null;
  children: FileFolderNode[];
  fileCount: number;
  updatedAt: string;
};

export type FileItem = {
  id: string;
  objectKey: string;
  mountKey: string;
  logicalPath: string;
  deliveryPath: string;
  assetType: string;
  assetState: string;
  visibility: StorageVisibility;
  mimeType: string;
  sizeBytes: number;
  checksumSha256?: string;
  etag: string;
  createdAt: string;
  updatedAt: string;
  publicUrl?: string;
  publishedUrl?: string;
  originalName: string;
  keyName: string;
  extension: string | null;
  folderId: string | null;
  folderPath: string | null;
  storageDriver: string;
  url?: string;
};
export function filterStorageFilesByVisibility(
  files: readonly FileItem[],
  visibility: StorageVisibility | "all",
): FileItem[] {
  return visibility === "all"
    ? [...files]
    : files.filter((file) => file.visibility === visibility);
}

export type FileDirectoryEntry = {
  path: string;
  name: string;
  updatedAt: string;
};
export type StorageEntryPayload = {
  id: string;
  storageKey?: string;
  objectKey: string;
  mountKey: string;
  logicalPath: string;
  deliveryPath: string;
  assetType: string;
  assetState: string;
  visibility: StorageVisibility;
  contentType: string;
  size: number;
  checksumSha256?: string;
  etag: string;
  createdAt: string;
  updatedAt: string;
  publicUrl?: string;
  publishedUrl?: string;
};
export type FileListResult = {
  mountKey: string;
  directory: string;
  directories: FileDirectoryEntry[];
  files: FileItem[];
};

export function mapStorageCatalogEntries(
  directory: string,
  mountKey: string,
  entries: readonly StorageCatalogEntryPayload[],
): FileListResult {
  const normalizedDirectory = normalizeDirectoryPath(directory);
  const directEntries = entries.filter(
    (entry) =>
      normalizeDirectoryPath(entry.logicalPath) !== normalizedDirectory &&
      getParentDirectoryPath(entry.logicalPath) === normalizedDirectory,
  );

  return {
    mountKey,
    directory: normalizedDirectory,
    directories: directEntries
      .filter((entry) => entry.entryKind === "directory")
      .map((entry) => ({
        path: normalizeDirectoryPath(entry.logicalPath),
        name: getDirectoryName(entry.logicalPath),
        updatedAt: entry.updatedAt,
      })),
    files: directEntries
      .filter((entry) => entry.entryKind === "file")
      .map((entry) => {
        if (
          !entry.objectKey ||
          !entry.deliveryPath ||
          !entry.assetType ||
          !entry.assetState ||
          !entry.visibility ||
          !entry.contentType ||
          entry.size === null ||
          !entry.etag
        ) {
          throw new Error(`Incomplete Storage file entry: ${entry.id}`);
        }

        return mapStorageEntryToFileItem({
          ...entry,
          objectKey: entry.objectKey,
          deliveryPath: entry.deliveryPath,
          assetType: entry.assetType,
          assetState: entry.assetState,
          visibility: entry.visibility,
          contentType: entry.contentType,
          size: entry.size,
          etag: entry.etag,
        });
      }),
  };
}
export type FileClipboardMode = "copy" | "move";
export type FileClipboardEntry =
  | {
      kind: "file";
      id: string;
      name: string;
      folderId: string | null;
      folderPath: string | null;
    }
  | {
      kind: "folder";
      id: string;
      name: string;
      parentId: string | null;
      path: string;
    };

export type PasteFilesResponse = {
  mode: FileClipboardMode;
  targetFolderId: string | null;
  targetFolderPath: string | null;
  fileCount: number;
  folderCount: number;
  fileIds: string[];
  fileCopies: Array<{ sourceFileId: string; fileId: string }>;
};

export function toErrorMessage(error: unknown, fallback: string) {
  if (!(error instanceof Error)) {
    return t(fallback);
  }

  if (
    error.message ===
    "A file with the same name already exists in the target folder"
  ) {
    return t("A file with the same name already exists in the target folder. Rename the file or choose another folder.");
  }

  if (
    error.message ===
    "A folder with the same name already exists in the target folder"
  ) {
    return t("A folder with the same name already exists in the target folder. Choose another folder.");
  }

  if (
    error.message ===
    "folder cannot be pasted into itself or its descendant folder"
  ) {
    return t("A folder cannot be pasted into itself or one of its descendants");
  }

  return t(error.message);
}

export function formatDateTime(
  value: string | null | undefined,
  fallback = "-",
) {
  if (!value) {
    return fallback;
  }

  const date = new Date(value);

  if (Number.isNaN(date.getTime())) {
    return fallback;
  }

  return format(date, "yyyy-MM-dd HH:mm:ss");
}

export function getVisibilityMeta(visibility: string) {
  if (visibility === "public") {
    return {
      label: msg("Public"),
      variant: "default" as const,
    };
  }

  if (visibility === "private") {
    return {
      label: msg("Private"),
      variant: "secondary" as const,
    };
  }

  return {
    label: visibility,
    variant: "outline" as const,
  };
}

export function isMediaMimeType(mimeType: string) {
  const type = mimeTypeEssence(mimeType);
  return (
    type.startsWith("image/") ||
    type.startsWith("video/") ||
    type.startsWith("audio/")
  );
}

export function isPdfMimeType(mimeType: string) {
  return mimeTypeEssence(mimeType) === "application/pdf";
}

export function isTextPreviewMimeType(mimeType: string) {
  const type = mimeTypeEssence(mimeType);
  return (
    type.startsWith("text/") ||
    type === "application/json" ||
    type.endsWith("+json") ||
    type === "application/xml" ||
    type.endsWith("+xml") ||
    type === "application/javascript"
  );
}

export function isPreviewableFile(file: FileItem) {
  return (
    isMediaMimeType(file.mimeType) ||
    isPdfMimeType(file.mimeType) ||
    isTextPreviewMimeType(file.mimeType)
  );
}

export function flattenFolders(
  folders: FileFolderNode[] | undefined,
): FileFolderNode[] {
  if (!folders?.length) {
    return [];
  }

  return folders.flatMap((folder) => [
    folder,
    ...flattenFolders(folder.children),
  ]);
}

export function findFolderById(
  folders: FileFolderNode[] | undefined,
  folderId: string | null,
): FileFolderNode | null {
  if (!folderId) {
    return null;
  }

  return (
    flattenFolders(folders).find((folder) => folder.id === folderId) ?? null
  );
}

export function getManagedFolderLabel(folderPath: string | null | undefined) {
  return folderPath?.trim() ? folderPath : "/";
}

export function buildManagedTargetPath(
  folderPath: string | null | undefined,
  fileName: string,
) {
  const normalizedFileName = fileName.trim();

  if (!normalizedFileName) {
    return getManagedFolderLabel(folderPath);
  }

  return folderPath?.trim()
    ? `${folderPath}/${normalizedFileName}`
    : normalizedFileName;
}

export function getChildFolders(
  folders: FileFolderNode[] | undefined,
  parentId: string | null,
): FileFolderNode[] {
  if (!folders?.length) {
    return [];
  }

  if (!parentId) {
    return folders;
  }

  return findFolderById(folders, parentId)?.children ?? [];
}

export function downloadBlob(blob: Blob, fileName: string) {
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = objectUrl;
  link.download = fileName;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
}

export function describeClipboardEntries(entries: FileClipboardEntry[]) {
  if (entries.length === 0) {
    return "No items";
  }

  const [firstEntry] = entries;

  if (entries.length === 1 && firstEntry) {
    return firstEntry.kind === "folder"
      ? `Folder ${firstEntry.name}`
      : `File ${firstEntry.name}`;
  }

  const folderCount = entries.filter((entry) => entry.kind === "folder").length;
  const fileCount = entries.length - folderCount;
  const parts = [
    folderCount > 0 ? `${folderCount} folders` : null,
    fileCount > 0 ? `${fileCount} files` : null,
  ].filter(Boolean);

  return parts.join(", ");
}

export function describeFileSystemItems(
  items: { type: "file" | "folder"; node: FileItem | FileFolderNode }[],
) {
  const files = items.flatMap((item) =>
    item.type === "file" ? [item.node as FileItem] : [],
  );
  const folders = items.flatMap((item) =>
    item.type === "folder" ? [item.node as FileFolderNode] : [],
  );

  if (files.length > 0 && folders.length > 0) {
    return `Delete ${files.length} files and recursively delete ${folders.length} folders with all descendants? This cannot be undone.`;
  }

  if (folders.length > 0) {
    return folders.length === 1
      ? `Recursively delete ${folders[0]?.path} and all descendants? This cannot be undone.`
      : `Recursively delete ${folders.length} folders and all descendants? This cannot be undone.`;
  }

  if (files.length > 0) {
    return files.length === 1
      ? `Delete ${files[0]?.originalName}? This cannot be undone.`
      : `Delete ${files.length} files? This cannot be undone.`;
  }

  return msg("This deletion cannot be undone.");
}

export function buildFileExportFileName(formatName: "csv") {
  const stamp = new Date().toISOString().replaceAll(":", "-");
  return `files-export-${stamp}.${formatName}`;
}

export function getOriginalNameFromLogicalPath(logicalPath: string) {
  const segments = logicalPath.split("/").filter(Boolean);
  return segments.at(-1) ?? logicalPath;
}

export function getManagedFileDisplayName(
  file: Pick<FileItem, "originalName">,
) {
  return file.originalName;
}

export function getFolderPathFromLogicalPath(logicalPath: string) {
  const segments = logicalPath.split("/").filter(Boolean);

  if (segments.length <= 1) {
    return null;
  }

  segments.pop();
  return `/${segments.join("/")}`;
}

export function getFileExtension(fileName: string) {
  const extension = fileName.includes(".")
    ? fileName.slice(fileName.lastIndexOf("."))
    : "";

  return extension.length > 0 ? extension.toLowerCase() : null;
}

export function buildLogicalPath(directory: string, fileName: string) {
  const normalizedDirectory = normalizeDirectoryPath(directory);
  const normalizedFileName = fileName.trim();

  if (!normalizedFileName) {
    throw new Error(msg("File name cannot be empty"));
  }

  return normalizedDirectory === DEFAULT_STORAGE_DIRECTORY
    ? normalizedFileName
    : `${normalizedDirectory.slice(1)}/${normalizedFileName}`;
}

export function isFolderMarkerName(fileName: string | null | undefined) {
  return fileName?.trim() === FOLDER_MARKER_FILE_NAME;
}

export function isFolderMarkerEntry(
  entry:
    Pick<FileItem, "originalName"> | Pick<StorageEntryPayload, "logicalPath">,
) {
  if ("originalName" in entry) {
    return isFolderMarkerName(entry.originalName);
  }

  return isFolderMarkerName(getOriginalNameFromLogicalPath(entry.logicalPath));
}

export function mapStorageEntryToFileItem(
  entry: StorageEntryPayload,
): FileItem {
  const originalName = getOriginalNameFromLogicalPath(entry.logicalPath);
  const folderPath = getFolderPathFromLogicalPath(entry.logicalPath);
  const publicUrl =
    entry.publicUrl ??
    (entry.visibility === "public" && entry.deliveryPath
      ? buildManagedPublicStorageUrl(
          entry.storageKey ?? "default",
          entry.deliveryPath,
        )
      : undefined);

  return {
    id: entry.id,
    objectKey: entry.objectKey,
    mountKey: entry.mountKey,
    logicalPath: entry.logicalPath,
    deliveryPath: entry.deliveryPath,
    assetType: entry.assetType,
    assetState: entry.assetState,
    visibility: entry.visibility,
    mimeType: entry.contentType,
    sizeBytes: entry.size,
    checksumSha256: entry.checksumSha256,
    etag: entry.etag,
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
    publicUrl,
    ...(entry.publishedUrl ? { publishedUrl: entry.publishedUrl } : {}),
    originalName,
    keyName: originalName,
    extension: getFileExtension(originalName),
    folderId: folderPath,
    folderPath,
    storageDriver: entry.mountKey,
    url: entry.visibility === "public" ? publicUrl : undefined,
  };
}

export function buildManagedPublicStorageUrl(
  storageKey: string,
  deliveryPath: string,
) {
  const query = new URLSearchParams({ deliveryPath });
  if (storageKey !== "default") query.set("storageKey", storageKey);
  return new URL(`/_/public/storage/content?${query}`, SERVICE_ORIGIN).href;
}
