import type { AppContext } from "../app/context.ts";
import type { Database } from "@platform/capability/contracts.ts";
import { allocateStoragePaths } from "./allocate.ts";
import { type StorageCatalogEntry, createStorageCatalog, StorageCatalogNotFoundError } from "./catalog.ts";
import type { Storage } from "./contracts.ts";
import { storagePublicUrl } from "./public-url.ts";
import {
  readDisposition,
  readPurpose,
  verifyStorageReadUrl,
} from "./read-url.ts";
import {
  createStorageUploadSessions,
  StorageUploadError,
} from "./upload-session.ts";
import {
  storageInstanceKey,
  storageLogicalPath,
  storageMountKey,
} from "./upload-ticket.ts";

export { StorageCatalogNotFoundError, StorageUploadError, storagePublicUrl };

type StorageApp = AppContext & {
  database(): Promise<Database>;
  storage(): Promise<Storage>;
};

export async function readStorageContent(
  app: StorageApp,
  input: Readonly<{ deliveryPath: string; storageKey?: string }>,
) {
  const catalog = createStorageCatalog(await app.database(), await app.storage());
  const result = await catalog.readPublic(
    storageLogicalPath(input.deliveryPath),
    input.storageKey ? storageInstanceKey(input.storageKey) : undefined,
  );
  if (!result) throw new StorageCatalogNotFoundError("Storage object not found");
  return result;
}

export async function readStorageSigned(
  app: StorageApp,
  input: Readonly<{
    storageKey: string;
    deliveryPath: string;
    visibility: "public" | "private";
    purpose: string;
    disposition?: string;
    expiresAt: string;
    signature: string;
    sign(canonical: string): Promise<string>;
  }>,
) {
  const storageKey = storageInstanceKey(input.storageKey);
  const deliveryPath = storageLogicalPath(input.deliveryPath);
  const purpose = readPurpose(input.purpose);
  const disposition = readDisposition(input.disposition, purpose);
  const verification = await verifyStorageReadUrl({
    storageKey,
    deliveryPath,
    visibility: input.visibility,
    purpose,
    disposition,
    expiresAt: input.expiresAt,
    signature: input.signature,
    sign: input.sign,
  });
  if (verification === "expired") throw new StorageReadExpired();
  if (verification !== "ok") throw new StorageReadInvalid();
  const catalog = createStorageCatalog(await app.database(), await app.storage());
  const result = await catalog.readByDeliveryPath(deliveryPath, storageKey, input.visibility);
  if (!result) throw new StorageCatalogNotFoundError("Storage object not found");
  const filename = deliveryPath.split("/").at(-1)?.replaceAll(/["\\\r\n]/g, "_") ?? "download";
  return { ...result, disposition, filename };
}

export async function createStorageUpload(app: StorageApp, input: Readonly<Record<string, unknown>>) {
  return startUpload(app, input, "create");
}

export async function resumeStorageUpload(app: StorageApp, input: Readonly<Record<string, unknown>>) {
  return startUpload(app, input, "resume");
}

export async function completeStorageUpload(
  app: StorageApp,
  input: Readonly<{
    id: string;
    sessionKey: string;
    parts?: readonly Readonly<{ partNumber: number; etag: string }>[];
  }>,
): Promise<StorageCatalogEntry> {
  const uploads = createStorageUploadSessions(await app.database(), await app.storage());
  const completed = await uploads.complete(
    input.id,
    input.sessionKey,
    input.parts ? { parts: input.parts } : undefined,
  );
  if (!completed.entry) throw new StorageCatalogNotFoundError("Storage object not found");
  return completed.entry;
}

export async function readStorageUploadStatus(
  app: StorageApp,
  input: Readonly<{ id: string; sessionKey: string }>,
) {
  return createStorageUploadSessions(await app.database(), await app.storage()).status(input.id, input.sessionKey);
}

export async function signStorageUpload(
  app: StorageApp,
  input: Readonly<{ id: string; sessionKey: string; partNumbers?: readonly number[] }>,
) {
  const uploads = createStorageUploadSessions(await app.database(), await app.storage());
  const status = await uploads.status(input.id, input.sessionKey);
  const requested = input.partNumbers ?? status.nextPartNumbers;
  if (!Array.isArray(requested) || requested.length > 100) {
    throw new TypeError("Invalid Storage upload partNumbers");
  }
  const allowed = new Set(status.nextPartNumbers);
  const partNumbers = requested.map((value) => {
    const part = Number(value);
    if (!allowed.has(part)) throw new TypeError("Invalid Storage upload partNumber");
    return part;
  });
  return uploads.signParts(input.id, input.sessionKey, partNumbers);
}

export async function abortStorageUpload(
  app: StorageApp,
  input: Readonly<{ id: string; sessionKey: string }>,
) {
  return createStorageUploadSessions(await app.database(), await app.storage()).abort(input.id, input.sessionKey);
}

async function startUpload(
  app: StorageApp,
  input: Readonly<Record<string, unknown>>,
  mode: "create" | "resume",
) {
  const storage = await app.storage();
  const mounted = storageMountKey(input.mountKey);
  const requestedLogicalPath = storageLogicalPath(input.logicalPath);
  const sizeBytes = Number(input.sizeBytes);
  if (!Number.isSafeInteger(sizeBytes) || sizeBytes < 1) throw new TypeError("Invalid Storage sizeBytes");
  const ticket = await storage.uploadTickets.verify(input.ticket, {
    sizeBytes,
    mountKey: mounted,
    logicalPath: requestedLogicalPath,
    visibility: input.visibility === "public" ? "public" : "private",
  });
  const requestedDeliveryPath = storageLogicalPath(input.deliveryPath ?? input.logicalPath);
  const conflict = input.deliveryPathConflict;
  if (conflict !== undefined && conflict !== "error" && conflict !== "random-suffix") {
    throw new TypeError("Invalid Storage deliveryPathConflict");
  }
  const paths = conflict === "random-suffix"
    ? await allocateStoragePaths(
        await app.database(),
        storageInstanceKey(input.storageKey),
        mounted,
        requestedLogicalPath,
        requestedDeliveryPath,
        ticket.id,
      )
    : { logicalPath: requestedLogicalPath, deliveryPath: requestedDeliveryPath };
  const uploads = createStorageUploadSessions(await app.database(), storage);
  const payload = {
    ...input,
    mountKey: mounted,
    logicalPath: paths.logicalPath,
    deliveryPath: paths.deliveryPath,
    ticketId: ticket.id,
  };
  return mode === "create" ? uploads.create(payload) : uploads.resume(payload);
}

export class StorageReadExpired extends Error {
  constructor() {
    super("Storage read URL is expired");
  }
}

export class StorageReadInvalid extends Error {
  constructor() {
    super("Storage read URL is invalid");
  }
}
