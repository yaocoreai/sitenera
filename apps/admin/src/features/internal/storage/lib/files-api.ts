import { HttpError } from "@admin/api/http/error";
import { t, msg } from "@admin/common/i18n";
import {
  storageApi,
  type StorageUploadSession,
  type StorageUploadStatus,
} from "@admin/api/modules/storage";
import { SERVICE_ORIGIN } from "@admin/api/http/origin";

import { storageFileCoveredBySelectedFolders } from "./paste-plan";
import {
  buildLogicalPath,
  DEFAULT_STORAGE_DIRECTORY,
  DEFAULT_STORAGE_MOUNT_KEY,
  getDirectoryName,
  getParentDirectoryPath,
  joinDirectoryPath,
  mapStorageCatalogEntries,
  mapStorageEntryToFileItem,
  normalizeDirectoryPath,
  toStorageRequestDirectory,
  type FileClipboardEntry,
  type FileClipboardMode,
  type FileFolderNode,
  type FileItem,
  type FileListResult,
  type PasteFilesResponse,
  type StorageCatalogEntryPayload,
  type StorageVisibility,
} from "./files";

const DEFAULT_STORAGE_KEY = "default";
const CATALOG_PAGE_SIZE = 500;

export type ManagedUploadStatus =
  | "creating_session"
  | "uploading"
  | "retrying"
  | "completing"
  | "success"
  | "aborting";

export type ManagedUploadOptions = {
  uploadTicket?: string;
  maxAttempts?: number;
  onProgress?: (progress: number) => void;
  signal?: AbortSignal;
  onStatusChange?: (status: ManagedUploadStatus) => void;
};

export type ListStorageFilesInput = {
  mountKey?: string;
  page?: number;
  pageSize?: number;
  keyword?: string;
  rootOnly?: boolean;
  includeSubfolders?: boolean;
  visibility?: StorageVisibility;
  folderId?: string | null;
};

export type ListStorageFilesResult = {
  items: FileItem[];
  total: number;
};

export type ListStorageBrowserInput = {
  mountKey?: string;
  keyword?: string;
  visibility?: "all" | "public" | "private";
  folderId?: string | null;
};

export type ListStorageBrowserResult = {
  directory: string;
  keyword: string;
  mountKeys: string[];
  breadcrumbs: { id: string | null; name: string }[];
  directories: FileFolderNode[];
  files: FileItem[];
};

type UploadSession = StorageUploadSession;
type UploadStatus = StorageUploadStatus;

export async function listManagedFiles(
  input: {
    mountKey?: string;
    directory?: string;
    keyword?: string;
    limit?: number;
    visibility?: StorageVisibility;
  } = {},
): Promise<FileListResult> {
  const mountKey = input.mountKey ?? DEFAULT_STORAGE_MOUNT_KEY;
  const response = input.limit
    ? await browseCatalog({
        mountKey,
        directory: input.directory,
        keyword: input.keyword,
        visibility: input.visibility,
        limit: input.limit,
        direct: true,
      })
    : await browseCatalogAll({
        mountKey,
        directory: input.directory,
        keyword: input.keyword,
        visibility: input.visibility,
        direct: true,
      });
  return mapStorageCatalogEntries(
    response.directory,
    mountKey,
    response.items.filter((entry) => entry.entryKind !== "file" || mapCatalogFile(entry)),
  );
}

export async function uploadManagedFile(
  input: {
    mountKey?: string;
    directory?: string;
    deliveryPathPrefix?: string;
    deliveryPathConflict?: "error" | "random-suffix";
    file: File;
    visibility: StorageVisibility;
  },
  options: ManagedUploadOptions = {},
): Promise<FileItem> {
  options.onStatusChange?.("creating_session");
  options.onProgress?.(0);
  let session: UploadSession | undefined;
  let completed = false;
  try {
    session = await resumeManagedUploadSession(input, options.signal, options.uploadTicket);
    const status = await storageApi.uploadStatus({
      id: session.id,
      sessionKey: session.sessionKey,
    }, { signal: options.signal });
    emitUploadProgress(options, uploadedBytesOf(session, status, input.file.size), input.file.size);
    if (session.uploadMode !== "multipart" || status.nextPartNumbers.length > 0) {
      options.onStatusChange?.("uploading");
    }
    const parts = await uploadManagedFileContent(session, status, input.file, options);
    options.onStatusChange?.("completing");
    const entry = await storageApi.uploadComplete({
      id: session.id,
      sessionKey: session.sessionKey,
      ...(parts.length > 0 ? { parts } : {}),
    }, { signal: options.signal });
    completed = true;
    const file = mapManagedStorageFileEntry(entry);
    options.onProgress?.(100);
    options.onStatusChange?.("success");
    return file;
  } catch (error) {
    if (session && !completed && !isUploadAbortError(error)) {
      options.onStatusChange?.("aborting");
      await abortManagedUploadSession(session);
    }
    throw error;
  }
}

export async function updateManagedFile(input: {
  mountKey?: string;
  objectKey: string;
  directory?: string;
  fileName?: string;
  deliveryPath?: string;
  visibility: StorageVisibility;
}): Promise<FileItem> {
  const response = await storageApi.updateEntry({
    storageKey: DEFAULT_STORAGE_KEY,
    mountKey: input.mountKey ?? DEFAULT_STORAGE_MOUNT_KEY,
    objectKey: input.objectKey,
    ...(input.directory !== undefined
      ? { directory: toStorageRequestDirectory(input.directory) ?? "" }
      : {}),
    ...(input.fileName?.trim() ? { filename: input.fileName.trim() } : {}),
    ...(input.deliveryPath?.trim() ? { deliveryPath: input.deliveryPath.trim() } : {}),
    visibility: input.visibility,
  });
  return mapManagedStorageFileEntry(response);
}

export async function copyManagedFile(input: {
  mountKey?: string;
  sourceObjectKey: string;
  directory?: string;
  fileName: string;
  visibility: StorageVisibility;
}): Promise<FileItem> {
  const response = await storageApi.copyEntry(
    buildCopyManagedFileBody(input),
  );
  return mapManagedStorageFileEntry(response);
}

export function buildCopyManagedFileBody(input: {
  mountKey?: string;
  sourceObjectKey: string;
  directory?: string;
  fileName: string;
  visibility: StorageVisibility;
}) {
  return {
    storageKey: DEFAULT_STORAGE_KEY,
    mountKey: input.mountKey ?? DEFAULT_STORAGE_MOUNT_KEY,
    sourceObjectKey: input.sourceObjectKey,
    directory: toStorageRequestDirectory(input.directory) ?? "",
    filename: input.fileName.trim(),
    deliveryPathConflict: "random-suffix" as const,
    visibility: input.visibility,
  };
}

export async function deleteManagedFile(file: FileItem): Promise<void> {
  await storageApi.deleteObject({
    storageKey: DEFAULT_STORAGE_KEY,
    objectKey: file.objectKey,
  });
}

export async function resolveManagedFileReadUrl(
  file: FileItem,
  input: { disposition?: string; purpose: string },
): Promise<string> {
  const response = await storageApi.createReadUrl({
    storageKey: DEFAULT_STORAGE_KEY,
    deliveryPath: file.deliveryPath,
    visibility: file.visibility,
    disposition: input.disposition,
    purpose: input.purpose,
  });
  return absoluteServiceUrl(response.url);
}

export async function resolveManagedFileReadUrls(
  files: FileItem[],
  input: { disposition?: string; purpose: string },
): Promise<Record<string, string>> {
  if (files.length === 0) return {};
  const groups = new Map<StorageVisibility, FileItem[]>();
  for (const file of files) {
    const group = groups.get(file.visibility) ?? [];
    group.push(file);
    groups.set(file.visibility, group);
  }
  const urls: Record<string, string> = {};
  for (const [visibility, group] of groups) {
    for (let offset = 0; offset < group.length; offset += 50) {
      const chunk = group.slice(offset, offset + 50);
      const response = await storageApi.createReadUrls({
        storageKey: DEFAULT_STORAGE_KEY,
        deliveryPaths: chunk.map((file) => file.deliveryPath),
        visibility,
        disposition: input.disposition,
        purpose: input.purpose,
      });
      chunk.forEach((file, index) => {
        const url = response[index]?.url;
        if (url) urls[file.id] = absoluteServiceUrl(url);
      });
    }
  }
  return urls;
}

export async function streamManagedFile(
  file: FileItem,
  input: { disposition?: string; purpose: string },
): Promise<Blob> {
  const url = await resolveManagedFileReadUrl(file, input);
  const response = await fetch(url);
  if (!response.ok) throw new Error(msg("Failed to read the storage file"));
  return response.blob();
}

export async function listStorageFolders(
  mountKey: string = DEFAULT_STORAGE_MOUNT_KEY,
): Promise<FileFolderNode[]> {
  const response = await browseCatalogAll({ mountKey });
  return buildFolderTree(response.items);
}

export async function listStorageMounts(
  storageKey: string = DEFAULT_STORAGE_KEY,
): Promise<Array<{ key: string; label: string; kind: "public" | "site"; siteId?: string }>> {
  const response = await storageApi.listMounts({ storageKey });
  return response.mounts;
}

export async function issueManagedUploadTicket(input?: {
  storageKey?: string;
  maxFileSize?: number;
  ttlSeconds?: number;
}): Promise<string> {
  const response = await storageApi.issueUploadTicket({
    storageKey: input?.storageKey ?? DEFAULT_STORAGE_KEY,
    maxFileSize: input?.maxFileSize,
    ttlSeconds: input?.ttlSeconds,
  });
  return response.token;
}

export async function browseStorageEntries(
  input: ListStorageBrowserInput = {},
): Promise<ListStorageBrowserResult> {
  const mountKey = input.mountKey ?? DEFAULT_STORAGE_MOUNT_KEY;
  const keyword = input.keyword?.trim() ?? "";
  const response = await browseCatalogAll({
    mountKey,
    directory: toStorageRequestDirectory(input.folderId),
    keyword,
    visibility: input.visibility,
    direct: !keyword,
  });
  const payload = keyword
    ? mapNestedBrowseEntries(response.directory, mountKey, response.items)
    : mapStorageCatalogEntries(
        response.directory,
        mountKey,
        response.items.filter((entry) => entry.entryKind !== "file" || mapCatalogFile(entry)),
      );
  return {
    directory: payload.directory,
    keyword,
    mountKeys: [mountKey],
    breadcrumbs: buildStorageBreadcrumbs(payload.directory),
    directories: payload.directories.map((entry) => ({
      id: entry.path,
      name: entry.name,
      path: entry.path,
      parentId: getParentDirectoryPath(entry.path),
      children: [],
      fileCount: 0,
      updatedAt: entry.updatedAt,
    })),
    files: payload.files,
  };
}

export async function listStorageFiles(
  input: ListStorageFilesInput = {},
): Promise<ListStorageFilesResult> {
  const page = Math.max(1, input.page ?? 1);
  const pageSize = Math.max(1, input.pageSize ?? 20);
  const keyword = input.keyword?.trim().toLowerCase() ?? "";
  const directory = normalizeDirectoryPath(input.rootOnly ? DEFAULT_STORAGE_DIRECTORY : input.folderId);
  const files = input.includeSubfolders
    ? await collectStorageFiles(directory, input.mountKey, input.visibility)
    : (await listManagedFiles({
        mountKey: input.mountKey,
        directory,
        visibility: input.visibility,
      })).files;
  const filtered = files.filter((file) => matchesKeyword(file, keyword));
  const start = (page - 1) * pageSize;
  return { items: filtered.slice(start, start + pageSize), total: filtered.length };
}

export async function getPublicStorageFile(
  fileId: string,
  mountKey: string = DEFAULT_STORAGE_MOUNT_KEY,
): Promise<FileItem | null> {
  try {
    const entry = await storageApi.readEntry({ id: fileId });
    const file = mapCatalogFile(entry, { allowMissingDeliveryPath: true });
    if (!file || file.mountKey !== mountKey) return null;
    return file;
  } catch (error) {
    if (error instanceof HttpError && error.status === 404) return null;
    throw error;
  }
}

export async function updateStorageFile(input: {
  mountKey?: string;
  fileId: string;
  deliveryPath: string;
  visibility: StorageVisibility;
}): Promise<FileItem> {
  const file = await requireStorageFile(input.fileId, input.mountKey);
  return updateManagedFile({
    mountKey: input.mountKey,
    objectKey: file.objectKey,
    deliveryPath: input.deliveryPath,
    visibility: input.visibility,
  });
}

export async function deletePublicStorageFile(
  fileId: string,
  mountKey: string = DEFAULT_STORAGE_MOUNT_KEY,
): Promise<void> {
  const file = await requireStorageFile(fileId, mountKey);
  await deleteManagedFile(file);
}

export async function createStorageFolder(input: {
  mountKey?: string;
  name: string;
  parentId?: string | null;
  visibility?: StorageVisibility;
}): Promise<FileFolderNode> {
  const name = input.name.trim();
  if (!name) throw new Error(msg("Folder name cannot be empty"));
  const entry = await storageApi.createDirectory({
    storageKey: DEFAULT_STORAGE_KEY,
    mountKey: input.mountKey ?? DEFAULT_STORAGE_MOUNT_KEY,
    directory: toStorageRequestDirectory(input.parentId) ?? "",
    name,
    visibility: input.visibility ?? "private",
  });
  return folderNode(normalizeDirectoryPath(entry.logicalPath), entry.updatedAt);
}

export async function updateStorageFolder(input: {
  mountKey?: string;
  folderId: string;
  name: string;
}): Promise<FileFolderNode> {
  const sourceDirectory = normalizeDirectoryPath(input.folderId);
  if (sourceDirectory === DEFAULT_STORAGE_DIRECTORY) {
    throw new Error(msg("The root folder cannot be renamed"));
  }
  const targetDirectory = joinDirectoryPath(getParentDirectoryPath(sourceDirectory), input.name);
  if (getDirectoryName(sourceDirectory) === input.name.trim()) {
    return folderNode(targetDirectory, new Date().toISOString());
  }
  await storageApi.renameDirectory({
    storageKey: DEFAULT_STORAGE_KEY,
    mountKey: input.mountKey ?? DEFAULT_STORAGE_MOUNT_KEY,
    sourceDirectory,
    targetDirectory,
  });
  return folderNode(targetDirectory, new Date().toISOString());
}

export async function deletePublicStorageFolder(
  folderId: string,
  mountKey: string = DEFAULT_STORAGE_MOUNT_KEY,
): Promise<void> {
  await storageApi.deleteDirectory({
    storageKey: DEFAULT_STORAGE_KEY,
    mountKey,
    directory: normalizeDirectoryPath(folderId),
  });
}

export async function pasteStorageEntries(input: {
  mountKey?: string;
  mode: FileClipboardMode;
  targetFolderId?: string | null;
  entries: Array<Pick<FileClipboardEntry, "kind" | "id">>;
}): Promise<PasteFilesResponse> {
  const targetDirectory = normalizeDirectoryPath(input.targetFolderId);
  const selectedFolders = input.entries
    .filter((entry) => entry.kind !== "file")
    .map((entry) => normalizeDirectoryPath(entry.id));
  const entries = [];
  for (const entry of input.entries) {
    if (entry.kind !== "file") {
      entries.push(entry);
      continue;
    }
    const file = await requireStorageFile(entry.id, input.mountKey);
    if (storageFileCoveredBySelectedFolders(normalizeDirectoryPath(file.folderPath), selectedFolders)) {
      continue;
    }
    entries.push(entry);
  }
  let fileCount = 0;
  let folderCount = 0;
  const fileIds: string[] = [];
  const fileCopies: Array<{ sourceFileId: string; fileId: string }> = [];
  for (const entry of entries) {
    if (entry.kind === "file") {
      const file = await pasteStorageFile(entry.id, input.mode, targetDirectory, input.mountKey);
      fileIds.push(file.id);
      if (input.mode === "copy") fileCopies.push({ sourceFileId: entry.id, fileId: file.id });
      fileCount += 1;
      continue;
    }
    const copies = await pasteStorageFolder(entry.id, input.mode, targetDirectory, input.mountKey);
    fileIds.push(...copies.map(({ file }) => file.id));
    fileCopies.push(...copies.map(({ sourceFileId, file }) => ({ sourceFileId, fileId: file.id })));
    folderCount += 1;
  }
  return {
    mode: input.mode,
    targetFolderId: targetDirectory === DEFAULT_STORAGE_DIRECTORY ? null : targetDirectory,
    targetFolderPath: targetDirectory === DEFAULT_STORAGE_DIRECTORY ? null : targetDirectory,
    fileCount,
    folderCount,
    fileIds,
    fileCopies,
  };
}

export function buildManagedUploadSessionBody(input: {
  mountKey?: string;
  directory?: string;
  deliveryPathPrefix?: string;
  file: File;
  visibility: StorageVisibility;
}) {
  const logicalPath = buildLogicalPath(input.directory ?? DEFAULT_STORAGE_DIRECTORY, input.file.name);
  return {
    mountKey: input.mountKey ?? DEFAULT_STORAGE_MOUNT_KEY,
    logicalPath,
    deliveryPath: input.deliveryPathPrefix
      ? buildLogicalPath(input.deliveryPathPrefix, input.file.name)
      : logicalPath,
    contentType: input.file.type || "application/octet-stream",
    sizeBytes: input.file.size,
    visibility: input.visibility,
    uploadMode: (input.file.size > 10 * 1024 * 1024 ? "multipart" : "auto") as "multipart" | "auto",
    assetType: assetTypeFor(input.file.type),
  };
}

async function browseCatalog(input: {
  mountKey?: string;
  directory?: string;
  keyword?: string;
  visibility?: StorageVisibility | "all";
  limit?: number;
  offset?: number;
  direct?: boolean;
}) {
  return storageApi.browseCatalog({
    storageKey: DEFAULT_STORAGE_KEY,
    mountKey: input.mountKey ?? DEFAULT_STORAGE_MOUNT_KEY,
    directory: toStorageRequestDirectory(input.directory),
    keyword: input.keyword?.trim() || undefined,
    visibility: input.visibility,
    limit: input.limit,
    ...(input.offset ? { offset: input.offset } : {}),
    ...(input.direct ? { direct: "true" } : {}),
  });
}

async function browseCatalogAll(input: {
  mountKey?: string;
  directory?: string;
  keyword?: string;
  visibility?: StorageVisibility | "all";
  direct?: boolean;
}) {
  const items: StorageCatalogEntryPayload[] = [];
  let directory = "";
  let previousFirstId: string | undefined;
  for (let offset = 0; ; offset += CATALOG_PAGE_SIZE) {
    const page = await browseCatalog({
      ...input,
      limit: CATALOG_PAGE_SIZE,
      offset,
    });
    const firstId = page.items[0]?.id;
    if (offset > 0 && firstId && firstId === previousFirstId) break;
    previousFirstId = firstId;
    directory = page.directory;
    items.push(...page.items);
    if (page.items.length < CATALOG_PAGE_SIZE) break;
  }
  return { directory, items };
}

function mapNestedBrowseEntries(
  directory: string,
  mountKey: string,
  entries: readonly StorageCatalogEntryPayload[],
): FileListResult {
  const current = normalizeDirectoryPath(directory);
  const nested = entries.filter(
    (entry) => normalizeDirectoryPath(entry.logicalPath) !== current,
  );
  return {
    mountKey,
    directory: current,
    directories: nested
      .filter((entry) => entry.entryKind === "directory")
      .map((entry) => ({
        path: normalizeDirectoryPath(entry.logicalPath),
        name: getDirectoryName(entry.logicalPath),
        updatedAt: entry.updatedAt,
      })),
    files: nested.flatMap((entry) => {
      const file = mapCatalogFile(entry);
      return file ? [file] : [];
    }),
  };
}

async function abortManagedUploadSession(session: UploadSession) {
  try {
    await storageApi.uploadAbort({
      id: session.id,
      sessionKey: session.sessionKey,
    });
  } catch {
    // The session may already be completed or aborted by the service.
  }
}

function uploadedBytesOf(session: UploadSession, status: UploadStatus, totalBytes: number) {
  if (session.upload.mode !== "multipart") {
    return status.uploadedParts.length > 0 ? totalBytes : 0;
  }
  const partSize = session.upload.partSize;
  return status.uploadedParts.reduce((sum, part) => {
    const start = (part.partNumber - 1) * partSize;
    return sum + Math.min(partSize, Math.max(0, totalBytes - start));
  }, 0);
}

function isUploadAbortError(error: unknown) {
  return error instanceof DOMException && error.name === "AbortError";
}

async function resumeManagedUploadSession(
  input: {
    mountKey?: string;
    directory?: string;
    deliveryPathPrefix?: string;
    deliveryPathConflict?: "error" | "random-suffix";
    file: File;
    visibility: StorageVisibility;
  },
  signal?: AbortSignal,
  uploadTicket?: string,
) {
  if (!uploadTicket) throw new Error(msg("An upload ticket from the owning feature is required"));
  return storageApi.uploadResume({
    ...buildManagedUploadSessionBody(input),
    storageKey: DEFAULT_STORAGE_KEY,
    ...(input.deliveryPathConflict ? { deliveryPathConflict: input.deliveryPathConflict } : {}),
    ticket: uploadTicket,
  }, { signal });
}

async function uploadManagedFileContent(
  session: UploadSession,
  status: UploadStatus,
  file: File,
  options: ManagedUploadOptions,
) {
  if (session.upload.mode === "multipart") {
    return uploadMultipart(session, status, file, options);
  }
  await withUploadRetry(async () => {
    if (session.upload.mode !== "single") throw new Error(msg("Upload session is missing a single-part upload target"));
    const response = await uploadStorageTarget({
      url: session.upload.url,
      method: session.upload.method,
      headers: session.upload.headers,
      body: file,
      signal: options.signal,
      onProgress: (loaded) => emitUploadProgress(options, loaded, file.size),
    });
    if (response.status !== 412 && (response.status < 200 || response.status >= 300)) {
      throw new Error(t("Failed to upload file: {status}", { status: response.status }));
    }
  }, options);
  return [];
}

async function uploadMultipart(
  session: UploadSession,
  status: UploadStatus,
  file: File,
  options: ManagedUploadOptions,
) {
  if (session.upload.mode !== "multipart") return [];
  if (status.nextPartNumbers.length === 0) return status.uploadedParts;
  const partSize = session.upload.partSize;
  const inline = new Map(session.upload.parts.map((part) => [part.partNumber, part]));
  const missing = status.nextPartNumbers.filter((partNumber) => !inline.has(partNumber));
  if (missing.length > 0) {
    const signed = await storageApi.uploadSign({
      id: session.id,
      sessionKey: session.sessionKey,
      partNumbers: missing,
    }, { signal: options.signal });
    for (const part of signed) inline.set(part.partNumber, part);
  }
  const uploaded: Array<{ partNumber: number; etag: string }> = [];
  let uploadedBytes = status.uploadedParts.reduce((sum, part) => {
    const start = (part.partNumber - 1) * partSize;
    return sum + Math.min(partSize, Math.max(0, file.size - start));
  }, 0);
  for (const partNumber of status.nextPartNumbers) {
    const part = inline.get(partNumber);
    if (!part) throw new Error(msg("Upload session is missing multipart parts"));
    const start = (partNumber - 1) * partSize;
    const end = Math.min(start + partSize, file.size);
    const chunk = file.slice(start, end);
    const response = await withUploadRetry(() => uploadStorageTarget({
      url: part.url,
      method: part.method,
      headers: part.headers,
      body: chunk,
      signal: options.signal,
      onProgress: (loaded) => emitUploadProgress(options, uploadedBytes + loaded, file.size),
    }), options);
    if (response.status < 200 || response.status >= 300) {
      throw new Error(t("Failed to upload part: {status}", { status: response.status }));
    }
    const etag = response.headers.etag;
    if (!etag) throw new Error(`Uploaded part is missing an ETag: ${part.partNumber}`);
    uploaded.push({ partNumber, etag });
    uploadedBytes += chunk.size;
    emitUploadProgress(options, uploadedBytes, file.size);
  }
  const merged = new Map(status.uploadedParts.map((part) => [part.partNumber, part.etag]));
  for (const part of uploaded) merged.set(part.partNumber, part.etag);
  return [...merged.entries()]
    .sort((left, right) => left[0] - right[0])
    .map(([partNumber, etag]) => ({ partNumber, etag }));
}

function uploadStorageTarget(input: {
  url: string;
  method: string;
  headers?: Record<string, string>;
  body: Blob;
  signal?: AbortSignal;
  onProgress?: (loaded: number) => void;
}) {
  return new Promise<{ status: number; headers: Record<string, string> }>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(input.method, input.url);
    xhr.withCredentials = false;
    for (const [key, value] of Object.entries(input.headers ?? {})) xhr.setRequestHeader(key, value);
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) input.onProgress?.(event.loaded);
    };
    const abort = () => xhr.abort();
    input.signal?.addEventListener("abort", abort, { once: true });
    xhr.onload = () => {
      input.signal?.removeEventListener("abort", abort);
      const headers: Record<string, string> = {};
      for (const line of xhr.getAllResponseHeaders().trim().split(/[\r\n]+/)) {
        const index = line.indexOf(":");
        if (index > 0) headers[line.slice(0, index).trim().toLowerCase()] = line.slice(index + 1).trim();
      }
      resolve({ status: xhr.status, headers });
    };
    xhr.onerror = () => reject(new Error(msg("Failed to upload file")));
    xhr.onabort = () => reject(new DOMException(msg("Upload aborted"), "AbortError"));
    if (input.signal?.aborted) {
      reject(new DOMException(msg("Upload aborted"), "AbortError"));
      return;
    }
    xhr.send(input.body);
  });
}

async function withUploadRetry<TResult>(run: () => Promise<TResult>, options: ManagedUploadOptions) {
  const maxAttempts = Math.max(1, options.maxAttempts ?? 2);
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await run();
    } catch (error) {
      lastError = error;
      if (error instanceof DOMException && error.name === "AbortError") throw error;
      if (attempt >= maxAttempts) break;
      options.onStatusChange?.("retrying");
      await wait(Math.min(3000, 800 * attempt), options.signal);
    }
  }
  throw lastError;
}

function wait(delayMs: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      signal?.removeEventListener("abort", abort);
      resolve();
    }, delayMs);
    const abort = () => {
      window.clearTimeout(timer);
      reject(new DOMException(msg("Upload aborted"), "AbortError"));
    };
    if (signal?.aborted) {
      abort();
      return;
    }
    signal?.addEventListener("abort", abort, { once: true });
  });
}

function emitUploadProgress(options: ManagedUploadOptions, loadedBytes: number, totalBytes: number) {
  if (!Number.isFinite(totalBytes) || totalBytes <= 0) return;
  options.onProgress?.(Math.max(0, Math.min(100, Math.round((loadedBytes / totalBytes) * 100))));
}

function assetTypeFor(contentType: string) {
  if (contentType.startsWith("image/")) return "image" as const;
  if (contentType.startsWith("video/")) return "video" as const;
  if (contentType.startsWith("audio/")) return "audio" as const;
  if (
    contentType.startsWith("text/") ||
    contentType.includes("json") ||
    contentType.includes("xml") ||
    contentType.includes("pdf")
  ) {
    return "document" as const;
  }
  return "binary" as const;
}

async function collectStorageFiles(
  directory: string,
  mountKey: string = DEFAULT_STORAGE_MOUNT_KEY,
  visibility?: StorageVisibility,
) {
  const response = await browseCatalogAll({
    mountKey,
    directory: toStorageRequestDirectory(directory),
    visibility,
  });
  return response.items.flatMap((entry) => {
    const file = mapCatalogFile(entry);
    return file ? [file] : [];
  });
}

async function pasteStorageFile(
  fileId: string,
  mode: FileClipboardMode,
  targetDirectory: string,
  mountKey: string = DEFAULT_STORAGE_MOUNT_KEY,
) {
  const file = await requireStorageFile(fileId, mountKey);
  if (mode === "move" && normalizeDirectoryPath(file.folderPath) === targetDirectory) return file;
  if (mode === "copy") {
    return copyManagedFile({
      mountKey,
      sourceObjectKey: file.objectKey,
      directory: targetDirectory,
      fileName: file.keyName,
      visibility: file.visibility,
    });
  }
  return updateManagedFile({
    mountKey,
    objectKey: file.objectKey,
    directory: targetDirectory,
    fileName: file.keyName,
    visibility: file.visibility,
  });
}

async function pasteStorageFolder(
  folderId: string,
  mode: FileClipboardMode,
  targetDirectory: string,
  mountKey: string = DEFAULT_STORAGE_MOUNT_KEY,
) {
  const sourceDirectory = normalizeDirectoryPath(folderId);
  const targetRootDirectory = joinDirectoryPath(targetDirectory, getDirectoryName(sourceDirectory));
  if (targetDirectory === sourceDirectory || targetDirectory.startsWith(`${sourceDirectory}/`)) {
    throw new Error("folder cannot be pasted into itself or its descendant folder");
  }
  if (mode === "move") {
    await storageApi.renameDirectory({
      storageKey: DEFAULT_STORAGE_KEY,
      mountKey,
      sourceDirectory,
      targetDirectory: targetRootDirectory,
    });
    return [];
  }
  const response = await browseCatalogAll({
    mountKey,
    directory: toStorageRequestDirectory(sourceDirectory),
  });
  const directories = response.items
    .filter((entry) => entry.entryKind === "directory")
    .map((entry) => normalizeDirectoryPath(entry.logicalPath))
    .filter((path) => path !== sourceDirectory && path.startsWith(`${sourceDirectory}/`))
    .sort((left, right) => left.split("/").length - right.split("/").length);
  await createStorageFolder({
    mountKey,
    name: getDirectoryName(targetRootDirectory),
    parentId: getParentDirectoryPath(targetRootDirectory),
  });
  for (const directory of directories) {
    const suffix = directory.slice(sourceDirectory.length);
    const target = normalizeDirectoryPath(`${targetRootDirectory}${suffix}`);
    await createStorageFolder({
      mountKey,
      name: getDirectoryName(target),
      parentId: getParentDirectoryPath(target),
    });
  }
  const copies = [];
  for (const entry of response.items) {
    const file = mapCatalogFile(entry, { allowMissingDeliveryPath: true });
    if (!file) continue;
    const folder = file.folderPath ?? DEFAULT_STORAGE_DIRECTORY;
    const suffix = normalizeDirectoryPath(folder) === sourceDirectory
      ? ""
      : normalizeDirectoryPath(folder).slice(sourceDirectory.length);
    copies.push({
      sourceFileId: file.id,
      file: await copyManagedFile({
        mountKey,
        sourceObjectKey: file.objectKey,
        directory: normalizeDirectoryPath(`${targetRootDirectory}${suffix}`),
        fileName: file.keyName,
        visibility: file.visibility,
      }),
    });
  }
  return copies;
}

async function requireStorageFile(fileId: string, mountKey: string = DEFAULT_STORAGE_MOUNT_KEY) {
  const file = await getPublicStorageFile(fileId, mountKey);
  if (!file) throw new Error(msg("The file does not exist or was deleted"));
  return file;
}

function mapManagedStorageFileEntry(entry: StorageCatalogEntryPayload) {
  const file = mapCatalogFile(entry, { allowMissingDeliveryPath: true });
  if (!file) throw new Error(`Incomplete Storage file entry: ${entry.id}`);
  return file;
}

function mapCatalogFile(
  entry: StorageCatalogEntryPayload,
  options?: { allowMissingDeliveryPath?: boolean },
) {
  if (
    entry.entryKind !== "file" ||
    !entry.objectKey ||
    (!entry.deliveryPath && !options?.allowMissingDeliveryPath) ||
    !entry.assetType ||
    !entry.assetState ||
    !entry.visibility ||
    !entry.contentType ||
    entry.size === null ||
    !entry.etag
  ) {
    return undefined;
  }
  return mapStorageEntryToFileItem({
    ...entry,
    objectKey: entry.objectKey,
    deliveryPath: entry.deliveryPath ?? "",
    assetType: entry.assetType,
    assetState: entry.assetState,
    visibility: entry.visibility,
    contentType: entry.contentType,
    size: entry.size,
    etag: entry.etag,
  });
}

function folderNode(path: string, updatedAt: string): FileFolderNode {
  return {
    id: path,
    name: getDirectoryName(path),
    path,
    parentId: getParentDirectoryPath(path),
    children: [],
    fileCount: 0,
    updatedAt,
  };
}

function buildFolderTree(entries: readonly StorageCatalogEntryPayload[]) {
  const nodes = new Map<string, FileFolderNode>();
  const directories = entries
    .filter((entry) => entry.entryKind === "directory")
    .map((entry) => ({ path: normalizeDirectoryPath(entry.logicalPath), updatedAt: entry.updatedAt }))
    .sort((left, right) => left.path.split("/").length - right.path.split("/").length);
  for (const directory of directories) {
    nodes.set(directory.path, folderNode(directory.path, directory.updatedAt));
  }
  const roots: FileFolderNode[] = [];
  for (const node of nodes.values()) {
    const parent = node.parentId && node.parentId !== DEFAULT_STORAGE_DIRECTORY
      ? nodes.get(node.parentId)
      : undefined;
    if (parent) parent.children.push(node);
    else roots.push(node);
  }
  return roots;
}

function buildStorageBreadcrumbs(directory: string) {
  const segments = normalizeDirectoryPath(directory).split("/").filter(Boolean);
  return [
    { id: null, name: "/" },
    ...segments.map((name, index) => ({
      id: `/${segments.slice(0, index + 1).join("/")}`,
      name,
    })),
  ];
}

function matchesKeyword(file: FileItem, keyword: string) {
  if (!keyword) return true;
  return [file.originalName, file.logicalPath, file.deliveryPath]
    .some((value) => value.toLowerCase().includes(keyword));
}

function absoluteServiceUrl(url: string) {
  if (/^https?:\/\//i.test(url)) return url;
  return new URL(url, SERVICE_ORIGIN).href;
}
