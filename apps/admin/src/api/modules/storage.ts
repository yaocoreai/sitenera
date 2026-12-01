import { requestService, type ServiceRequestOptions } from "../http/function";

export type StorageVisibility = "public" | "private";

export type StorageCatalogEntryPayload = {
  id: string;
  storageKey: string;
  entryKind: "directory" | "file";
  objectKey: string | null;
  mountKey: string;
  logicalPath: string;
  deliveryPath: string | null;
  assetType: string | null;
  assetState: string | null;
  visibility: StorageVisibility | null;
  contentType: string | null;
  size: number | null;
  etag: string | null;
  createdAt: string;
  updatedAt: string;
  publishedUrl?: string;
};

export type StorageCatalogBrowse = Readonly<{
  directory: string;
  items: StorageCatalogEntryPayload[];
}>;

export type StorageReadUrl = Readonly<{
  url: string;
}>;

export type StorageUploadPart = Readonly<{
  partNumber: number;
  method: "PUT";
  url: string;
  headers?: Record<string, string>;
}>;

export type StorageUploadSession = Readonly<{
  id: string;
  sessionKey: string;
  uploadMode: "single" | "multipart";
  partSize?: number | null;
  upload:
    | Readonly<{ mode: "single"; method: "PUT"; url: string; headers?: Record<string, string> }>
    | Readonly<{ mode: "multipart"; method: "PUT"; partSize: number; parts: readonly StorageUploadPart[] }>;
}>;

export type StorageUploadStatus = Readonly<{
  uploadedParts: readonly { partNumber: number; etag: string }[];
  nextPartNumbers: readonly number[];
}>;

export type StorageCompletedUpload = StorageCatalogEntryPayload;

export type StorageMount = Readonly<{
  key: string;
  label: string;
  kind: "public" | "site";
  siteId?: string;
}>;

export type StorageRuntimeQuery = Readonly<{
  status?: string;
  storageKey?: string;
  limit?: number;
}>;

export type StorageSession = Readonly<{
  id: string;
  ticketId?: string | null;
  storageKey: string;
  objectKey?: string;
  mountKey: string;
  logicalPath: string;
  deliveryPath: string;
  assetType?: string;
  contentType?: string;
  transport?: string;
  uploadMode: "single" | "multipart";
  sizeBytes: number | null;
  checksumSha256?: string | null;
  partSize?: number | null;
  visibility: "public" | "private";
  status: "pending" | "cleanup_pending" | "completed" | "aborted";
  expiresAt: string;
  createdAt: string;
  updatedAt: string;
}>;

export type StorageRuntime = Readonly<{
  available: boolean;
  checkedAt: string;
  summary: Readonly<{
    objects: number;
    bytes: number | null;
    entries: number;
    files: number;
    folders: number;
    uploadSessions: number;
    pending: number;
    expiredPending: number;
  }>;
  byStatus: readonly { status: string; count: number }[];
  sessions: readonly StorageSession[];
}>;

export type StorageCatalogBrowseQuery = Readonly<{
  storageKey?: string;
  mountKey?: string;
  directory?: string;
  keyword?: string;
  visibility?: StorageVisibility | "all";
  limit?: number;
  offset?: number;
  direct?: "true";
}>;

export const storageApi = {
  browseCatalog: (input: StorageCatalogBrowseQuery) =>
    requestService<StorageCatalogBrowse>("GET", "admin/storage/catalog-browse", input),
  readEntry: (input: Readonly<{ id: string }>) =>
    requestService<StorageCatalogEntryPayload>("GET", "admin/storage/entry-read", input),
  updateEntry: (input: unknown) =>
    requestService<StorageCatalogEntryPayload>("PATCH", "admin/storage/entry-update", input),
  copyEntry: (input: unknown) =>
    requestService<StorageCatalogEntryPayload>("POST", "admin/storage/entry-copy", input),
  deleteObject: (input: unknown) =>
    requestService<unknown>("POST", "admin/storage/object-delete", input),
  createReadUrl: (input: unknown) =>
    requestService<StorageReadUrl>("POST", "admin/storage/read-url-create", input),
  createReadUrls: (input: unknown) =>
    requestService<StorageReadUrl[]>("POST", "admin/storage/read-urls-create", input),
  listMounts: (input: Readonly<{ storageKey: string }>) =>
    requestService<{ mounts: StorageMount[] }>("GET", "admin/storage/mount-list", input),
  issueUploadTicket: (input: unknown) =>
    requestService<{ token: string }>("POST", "admin/storage/upload-ticket-issue", input),
  createDirectory: (input: unknown) =>
    requestService<StorageCatalogEntryPayload>("POST", "admin/storage/directory-create", input),
  renameDirectory: (input: unknown) =>
    requestService<unknown>("POST", "admin/storage/directory-rename", input),
  deleteDirectory: (input: unknown) =>
    requestService<unknown>("POST", "admin/storage/directory-delete", input),
  readRuntime: (input: StorageRuntimeQuery = {}) =>
    requestService<StorageRuntime>("GET", "admin/storage/runtime-read", input),
  uploadStatus: (input: unknown, options?: ServiceRequestOptions) =>
    requestService<StorageUploadStatus>("GET", "public/storage/upload-status", input, options),
  uploadComplete: (input: unknown, options?: ServiceRequestOptions) =>
    requestService<StorageCompletedUpload>("POST", "public/storage/upload-complete", input, options),
  uploadAbort: (input: unknown) =>
    requestService<unknown>("POST", "public/storage/upload-abort", input),
  uploadResume: (input: unknown, options?: ServiceRequestOptions) =>
    requestService<StorageUploadSession>("POST", "public/storage/upload-resume", input, options),
  uploadSign: (input: unknown, options?: ServiceRequestOptions) =>
    requestService<StorageUploadPart[]>("POST", "public/storage/upload-sign", input, options),
};
