import { orm, type TableQuery } from "@platform/database/builder.ts";
import { expr, Expression } from "@platform/database/expression.ts";
import type { Database, DatabaseStatement } from "@platform/capability/contracts.ts";
import type { Storage } from "./contracts.ts";
import {
  storageInstanceKey,
  storageObjectKey,
  storageLogicalPath,
  storageMountKey,
} from "./upload-ticket.ts";

type EntryRow = Readonly<{
  id: string;
  storage_key: string;
  entry_kind: "directory" | "file";
  object_key?: string | null;
  mount_key: string;
  logical_path: string;
  delivery_path?: string | null;
  visibility?: "public" | "private" | null;
  asset_type?: "binary" | "image" | "video" | "audio" | "document" | null;
  asset_state?: string | null;
  created_at: string;
  updated_at: string;
  content_type?: string | null;
  size?: number;
  checksum_sha256?: string | null;
  etag?: string | null;
}>;

const ENTRY_SELECT =
  "select e.*,o.content_type,o.size,o.checksum_sha256,o.etag from storage_entries e";
const DIRECTORY_STATEMENT_CHUNK_SIZE = 200;
const STORAGE_OPERATION_CONCURRENCY = 20;

export function createStorageCatalog(database: Database, storage: Storage) {
  const getById = async (id: string) => readStorageEntry(database, id);
  const getByObjectKey = async (
    storageKeyInput: unknown,
    objectKeyInput: unknown,
  ) => {
    const storageKey = storageInstanceKey(storageKeyInput);
    const objectKey = storageObjectKey(objectKeyInput);
    const db = orm(database);
    const row = await db
      .table("storage_entries")
      .as("e")
      .selectRaw("e.*,o.content_type,o.size,o.checksum_sha256,o.etag")
      .joinRaw(
        "join storage_objects o on o.storage_key=e.storage_key and o.object_key=e.object_key and o.deleted_at is null",
      )
      .whereRaw(
        "e.storage_key=? and e.object_key=? and e.entry_kind='file' and e.deleted_at is null",
        storageKey,
        objectKey,
      )
      .limitRaw("1")
      .first<EntryRow>();
    return row ? mapEntry(row) : undefined;
  };
  const getByDeliveryPath = async (
    deliveryPathInput: unknown,
    storageKeyInput?: unknown,
    visibilityInput: unknown = "private",
  ) => {
    const storageKey = storageInstanceKey(storageKeyInput),
      deliveryPath = storageLogicalPath(deliveryPathInput),
      visibility = normalizeVisibility(visibilityInput);
    const db = orm(database);
    const row = await db
      .table("storage_entries")
      .as("e")
      .selectRaw("e.*,o.content_type,o.size,o.checksum_sha256,o.etag")
      .joinRaw(
        "join storage_objects o on o.storage_key=e.storage_key and o.object_key=e.object_key and o.deleted_at is null",
      )
      .whereRaw(
        "e.storage_key=? and e.delivery_path=? and e.visibility=? and e.entry_kind='file' and e.asset_state='ready' and e.deleted_at is null",
        storageKey,
        deliveryPath,
        visibility,
      )
      .limitRaw("1")
      .first<EntryRow>();
    return row ? mapEntry(row) : undefined;
  };
  const readByDeliveryPath = async (
    deliveryPathInput: unknown,
    storageKeyInput?: unknown,
    visibilityInput: unknown = "private",
  ) => {
    const entry = await getByDeliveryPath(
      deliveryPathInput,
      storageKeyInput,
      visibilityInput,
    );
    if (!entry?.objectKey) return undefined;
    const object = await storage.get(entry.objectKey);
    return object?.body ? { entry, body: object.body } : undefined;
  };

  return {
    async browse(
      input: Readonly<{
        storageKey?: unknown;
        mountKey?: unknown;
        directory?: unknown;
        keyword?: unknown;
        visibility?: unknown;
        limit?: unknown;
        offset?: unknown;
        direct?: unknown;
      }>,
    ) {
      const storageKey = storageInstanceKey(input.storageKey),
        mountKey = storageMountKey(input.mountKey);
      const directory =
        input.directory === undefined || input.directory === ""
          ? ""
          : storageLogicalPath(input.directory);
      const direct = input.direct === true || input.direct === "true";
      const predicates = [
        "e.storage_key=?",
        "e.mount_key=?",
        "e.deleted_at is null",
      ];
      const values: unknown[] = [storageKey, mountKey];
      if (direct && directory) {
        const prefix = `${directory}/`;
        predicates.push("e.logical_path>=? and e.logical_path<? and instr(substr(e.logical_path, ?), '/')=0");
        values.push(prefix, storagePathUpperBound(prefix), storagePathRemainderIndex(prefix));
      } else if (direct) {
        predicates.push("instr(e.logical_path, '/')=0");
      } else if (directory) {
        const prefix = `${directory}/`;
        predicates.push("(e.logical_path=? or (e.logical_path>=? and e.logical_path<?))");
        values.push(directory, prefix, storagePathUpperBound(prefix));
      }
      const keyword = String(input.keyword ?? "").trim().toLowerCase();
      if (keyword) {
        predicates.push("instr(lower(e.logical_path), ?)>0");
        values.push(keyword);
      }
      if (input.visibility && input.visibility !== "all") {
        if (input.visibility !== "public" && input.visibility !== "private")
          throw new TypeError("Invalid Storage visibility");
        predicates.push("e.visibility=?");
        values.push(input.visibility);
      }
      const limit = Number(input.limit ?? 500);
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500)
        throw new TypeError("Invalid Storage limit");
      const offset = Number(input.offset ?? 0);
      if (!Number.isSafeInteger(offset) || offset < 0)
        throw new TypeError("Invalid Storage offset");
      const db = orm(database);
      const rows = await db
        .table("storage_entries")
        .as("e")
        .selectRaw("e.*,o.content_type,o.size,o.checksum_sha256,o.etag")
        .joinRaw(
          "left join storage_objects o on o.storage_key=e.storage_key and o.object_key=e.object_key and o.deleted_at is null",
        )
        .whereRaw(predicates.join(" and "))
        .orderByRaw("e.logical_path")
        .limitRaw("?")
        .offsetRaw("?")
        .statement(...values, limit, offset)
        .all<EntryRow>();
      return { directory, items: rows.results.map(mapEntry) };
    },
    async put(
      input: Readonly<{
        storageKey?: unknown;
        mountKey?: unknown;
        logicalPath: unknown;
        deliveryPath?: unknown;
        visibility?: unknown;
        assetType?: unknown;
        contentType?: unknown;
        body: Uint8Array;
      }>,
    ) {
      const storageKey = storageInstanceKey(input.storageKey),
        mountKey = storageMountKey(input.mountKey),
        logicalPath = storageLogicalPath(input.logicalPath);
      const visibility = input.visibility ?? "private";
      if (visibility !== "public" && visibility !== "private")
        throw new TypeError("Invalid Storage visibility");
      const deliveryPath =
        input.deliveryPath === undefined
          ? logicalPath
          : storageLogicalPath(input.deliveryPath);
      const assetType = normalizeAssetType(input.assetType);
      const contentType =
        typeof input.contentType === "string" && input.contentType.trim()
          ? input.contentType.trim()
          : "application/octet-stream";
      const checksumSha256 = await sha256Hex(input.body);
      const id = await writeObjectEntry(database, storage, {
        storageKey,
        mountKey,
        logicalPath,
        deliveryPath,
        visibility,
        assetType,
        contentType,
        size: input.body.byteLength,
        checksumSha256,
        body: new Blob([new Uint8Array(input.body)]),
      });
      return getById(id);
    },
    async attachUploadedObject(
      input: Readonly<{
        storageKey: unknown;
        objectKey: unknown;
        mountKey: unknown;
        logicalPath: unknown;
        deliveryPath: unknown;
        visibility: unknown;
        assetType: unknown;
        contentType: unknown;
        size: unknown;
        etag: unknown;
        uploadSessionId?: string;
        checksumSha256?: unknown;
      }>,
    ) {
      const storageKey = storageInstanceKey(input.storageKey),
        mountKey = storageMountKey(input.mountKey),
        logicalPath = storageLogicalPath(input.logicalPath),
        deliveryPath = storageLogicalPath(input.deliveryPath),
        visibility = normalizeVisibility(input.visibility),
        assetType = normalizeAssetType(input.assetType);
      const objectKey = storageObjectKey(input.objectKey);
      if (typeof input.contentType !== "string" || !input.contentType.trim())
        throw new TypeError("Invalid Storage contentType");
      const size = Number(input.size);
      if (!Number.isSafeInteger(size) || size < 0)
        throw new TypeError("Invalid Storage size");
      if (typeof input.etag !== "string" || !input.etag.trim())
        throw new TypeError("Invalid Storage etag");
      const checksumSha256 = normalizeChecksum(input.checksumSha256);
      const now = new Date().toISOString(),
        id = crypto.randomUUID();
      const db = orm(database);
      await database.batch([
        db
          .table("storage_objects")
          .insert({
            id: crypto.randomUUID(),
            storage_key: storageKey,
            object_key: objectKey,
            content_type: input.contentType.trim(),
            size,
            checksum_sha256: checksumSha256,
            etag: input.etag.trim(),
            created_at: now,
            updated_at: now,
            deleted_at: null,
          })
          .statement(),
        db
          .table("storage_entries")
          .insert({
            id,
            storage_key: storageKey,
            entry_kind: "file",
            object_key: objectKey,
            mount_key: mountKey,
            logical_path: logicalPath,
            delivery_path: deliveryPath,
            visibility,
            asset_type: assetType,
            asset_state: "ready",
            created_at: now,
            updated_at: now,
            deleted_at: null,
          })
          .statement(),
        ...(input.uploadSessionId ? [
          db
            .table("storage_upload_sessions")
            .where("id", input.uploadSessionId)
            .where("status", "pending")
            .update({ status: "completed", updated_at: now })
            .statement(),
          db
            .table("storage_upload_parts")
            .where("session_id", input.uploadSessionId)
            .delete()
            .statement(),
        ] : []),
      ]);
      return getById(id);
    },
    async createDirectory(
      input: Readonly<{
        storageKey?: unknown;
        mountKey?: unknown;
        directory?: unknown;
        name: unknown;
        visibility?: unknown;
      }>,
    ) {
      const storageKey = storageInstanceKey(input.storageKey),
        mountKey = storageMountKey(input.mountKey);
      const parent =
        input.directory === undefined || input.directory === ""
          ? ""
          : storageLogicalPath(input.directory);
      if (
        typeof input.name !== "string" ||
        !input.name.trim() ||
        input.name.includes("/") ||
        input.name.includes("\\")
      )
        throw new TypeError("Invalid Storage directory name");
      const logicalPath = storageLogicalPath(
        parent ? `${parent}/${input.name.trim()}` : input.name.trim(),
      );
      const now = new Date().toISOString(),
        id = crypto.randomUUID();
      const db = orm(database);
      await db
        .table("storage_entries")
        .insert({
          id,
          storage_key: storageKey,
          entry_kind: "directory",
          object_key: null,
          mount_key: mountKey,
          logical_path: logicalPath,
          delivery_path: null,
          visibility: normalizeVisibility(input.visibility ?? "private"),
          asset_type: null,
          asset_state: null,
          created_at: now,
          updated_at: now,
          deleted_at: null,
        })
        .run();
      return getById(id);
    },
    getById,
    getByObjectKey,
    async updateEntry(
      input: Readonly<{
        storageKey?: unknown;
        objectKey: unknown;
        mountKey?: unknown;
        logicalPath?: unknown;
        directory?: unknown;
        filename?: unknown;
        deliveryPath?: unknown;
        visibility?: unknown;
      }>,
    ) {
      const current = await getByObjectKey(input.storageKey, input.objectKey);
      if (!current)
        throw new StorageCatalogNotFoundError("Storage object not found");
      const mountKey =
        input.mountKey === undefined
          ? current.mountKey
          : storageMountKey(input.mountKey);
      const logicalPath = resolveLogicalPath(current.logicalPath, input);
      const deliveryPath =
        input.deliveryPath === undefined
          ? current.deliveryPath
          : storageLogicalPath(input.deliveryPath);
      const visibility = normalizeVisibility(
        input.visibility ?? current.visibility,
      );
      const now = new Date().toISOString();
      const db = orm(database);
      await database.batch([
        db
          .table("storage_entries")
          .where("id", current.id)
          .whereNull("deleted_at")
          .update({
            mount_key: mountKey,
            logical_path: logicalPath,
            delivery_path: deliveryPath,
            visibility,
            updated_at: now,
          })
          .statement(),
      ]);
      return getById(current.id);
    },
    async copyEntry(
      input: Readonly<{
        storageKey?: unknown;
        sourceObjectKey: unknown;
        mountKey?: unknown;
        logicalPath?: unknown;
        directory?: unknown;
        filename?: unknown;
        deliveryPath?: unknown;
        visibility?: unknown;
      }>,
    ) {
      const source = await getByObjectKey(
        input.storageKey,
        input.sourceObjectKey,
      );
      if (!source || !source.objectKey)
        throw new StorageCatalogNotFoundError("Storage object not found");
      const object = await storage.get(source.objectKey);
      if (!object?.body)
        throw new StorageCatalogNotFoundError(
          "Storage object content not found",
        );
      const logicalPath =
        input.logicalPath === undefined &&
        input.directory === undefined &&
        input.filename === undefined
          ? copyLogicalPath(source.logicalPath)
          : resolveLogicalPath(source.logicalPath, input);
      const deliveryPath = storageLogicalPath(
        input.deliveryPath ?? logicalPath,
      );
      const id = await writeObjectEntry(database, storage, {
        storageKey: source.storageKey,
        mountKey: input.mountKey
          ? storageMountKey(input.mountKey)
          : source.mountKey,
        logicalPath,
        deliveryPath,
        visibility: normalizeVisibility(input.visibility ?? source.visibility),
        assetType: normalizeAssetType(source.assetType),
        contentType: source.contentType ?? "application/octet-stream",
        size: source.size ?? object.size ?? 0,
        checksumSha256: source.checksumSha256 ?? null,
        body: object.body,
      });
      return getById(id);
    },
    async deleteObject(storageKeyInput: unknown, objectKeyInput: unknown) {
      const current = await getByObjectKey(storageKeyInput, objectKeyInput);
      if (!current || !current.objectKey) return undefined;
      const now = new Date().toISOString();
      const db = orm(database);
      await database.batch([
        db
          .table("storage_entries")
          .where("id", current.id)
          .whereNull("deleted_at")
          .update({
            deleted_at: now,
            physical_delete_status: "pending",
            physical_delete_error: null,
            updated_at: now,
          })
          .statement(),
        db
          .table("storage_objects")
          .where("storage_key", current.storageKey)
          .where("object_key", current.objectKey)
          .whereNull("deleted_at")
          .update({ deleted_at: now, updated_at: now })
          .statement(),
      ]);
      await finalizePhysicalDelete(database, storage, current.id, current.objectKey);
      return current;
    },
    async renameDirectory(
      input: Readonly<{
        storageKey?: unknown;
        mountKey?: unknown;
        sourceDirectory: unknown;
        targetDirectory: unknown;
      }>,
    ) {
      const storageKey = storageInstanceKey(input.storageKey),
        mountKey = storageMountKey(input.mountKey),
        source = storageLogicalPath(input.sourceDirectory),
        target = storageLogicalPath(input.targetDirectory);
      assertDirectoryMove(source, target);
      const entries = await findDirectoryEntries(
        database,
        storageKey,
        mountKey,
        source,
      );
      if (!entries.length)
        throw new StorageCatalogNotFoundError("Storage directory not found");
      if (source === target)
        return { storageKey, mountKey, path: target, affectedCount: 0, entryIds: [] as string[] };
      const now = new Date().toISOString();
      const updates = chunk(entries, 30).map(part => {
        const cases = part.map(() => "when ? then ?").join(" ");
        const paths = part.flatMap(entry => [entry.id, replacePathPrefix(entry.logical_path, source, target)]);
        return orm(database).table("storage_entries")
          .whereIn("id", part.map(entry => entry.id)).whereNull("deleted_at")
          .updateRaw(`logical_path=case id ${cases} else logical_path end, updated_at=?`, ...paths, now).statement();
      });
      await database.batch(updates);
      return {
        storageKey,
        mountKey,
        path: target,
        affectedCount: entries.length,
        entryIds: entries.map((entry) => entry.id),
      };
    },
    async deleteDirectory(
      input: Readonly<{
        storageKey?: unknown;
        mountKey?: unknown;
        directory: unknown;
      }>,
    ) {
      const storageKey = storageInstanceKey(input.storageKey),
        mountKey = storageMountKey(input.mountKey),
        directory = storageLogicalPath(input.directory);
      const entries = await findDirectoryEntries(
        database,
        storageKey,
        mountKey,
        directory,
      );
      if (!entries.length)
        throw new StorageCatalogNotFoundError("Storage directory not found");
      const now = new Date().toISOString();
      await batchInChunks(
        database,
        entries.flatMap((entry) => {
          const db = orm(database);
          return [
            (entry.object_key ? db
              .table("storage_entries")
              .updateRaw(
                "deleted_at=?,physical_delete_status='pending',physical_delete_error=null,updated_at=?",
              )
              .whereRaw("id=? and deleted_at is null") : db
                .table("storage_entries")
                .updateRaw("deleted_at=?,updated_at=?")
                .whereRaw("id=? and deleted_at is null")).statement()
              .bind(now, now, entry.id),
            ...(entry.object_key
              ? [
                  db
                    .table("storage_objects")
                    .where("storage_key", storageKey)
                    .where("object_key", entry.object_key)
                    .whereNull("deleted_at")
                    .update({ deleted_at: now, updated_at: now })
                    .statement(),
                ]
              : []),
          ];
        }),
      );
      const objectEntries = entries.flatMap((entry) =>
        entry.object_key ? [{ id: entry.id, objectKey: entry.object_key }] : [],
      );
      const outcomes = await mapWithConcurrency(
        objectEntries,
        STORAGE_OPERATION_CONCURRENCY,
        (entry) => finalizePhysicalDelete(database, storage, entry.id, entry.objectKey),
      );
      const physicalDeleteFailedCount = outcomes.filter(
        (succeeded) => !succeeded,
      ).length;
      return {
        storageKey,
        mountKey,
        path: directory,
        affectedCount: entries.length,
        entryIds: entries.map((entry) => entry.id),
        objectKeys: objectEntries.map((entry) => entry.objectKey),
        ...(physicalDeleteFailedCount ? { physicalDeleteFailedCount } : {}),
      };
    },
    async sweepPhysicalDeletes(limitInput: unknown = 100) {
      const limit = Number(limitInput);
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500)
        throw new TypeError("Invalid Storage physical delete sweep limit");
      const db = orm(database);
      const rows = await db
        .table("storage_entries")
        .select("id", "object_key")
        .whereIn("physical_delete_status", ["pending", "failed"])
        .whereNotNull("object_key")
        .orderBy("updated_at")
        .orderBy("id")
        .limit(limit)
        .getResult<{ id: string; object_key: string }>();
      const outcomes = await mapWithConcurrency(
        rows.results,
        STORAGE_OPERATION_CONCURRENCY,
        (row) => finalizePhysicalDelete(database, storage, row.id, row.object_key),
      );
      const succeeded = outcomes.filter(Boolean).length;
      return {
        scanned: rows.results.length,
        succeeded,
        failed: rows.results.length - succeeded,
        lastEntryId: rows.results.at(-1)?.id ?? null,
        remainingPossible: rows.results.length === limit && succeeded > 0,
      };
    },
    getByDeliveryPath,
    readByDeliveryPath,
    async readPublic(deliveryPathInput: unknown, storageKeyInput?: unknown) {
      const result = await readByDeliveryPath(
        deliveryPathInput,
        storageKeyInput,
        "public",
      );
      return result
        ? {
            body: result.body,
            contentType: result.entry.contentType ?? "application/octet-stream",
            size: result.entry.size ?? 0,
            etag: result.entry.etag ?? "",
            objectKey: result.entry.objectKey ?? "",
          }
        : undefined;
    },
  };
}
export class StorageCatalogNotFoundError extends Error {}
async function writeObjectEntry(
  database: Database,
  storage: Storage,
  params: Readonly<{
    storageKey: string;
    mountKey: string;
    logicalPath: string;
    deliveryPath: string;
    visibility: "public" | "private";
    assetType: "binary" | "image" | "video" | "audio" | "document";
    contentType: string;
    size: number;
    checksumSha256: string | null;
    body: BodyInit;
  }>,
) {
  const objectKey = `${params.storageKey}/${crypto.randomUUID()}`;
  const written = await storage.put(objectKey, params.body, {
    contentType: params.contentType,
  });
  const now = new Date().toISOString();
  const id = crypto.randomUUID();
  try {
    const db = orm(database);
    await database.batch([
      db
        .table("storage_objects")
        .insert({
          id: crypto.randomUUID(),
          storage_key: params.storageKey,
          object_key: objectKey,
          content_type: params.contentType,
          size: params.size,
          checksum_sha256: params.checksumSha256,
          etag: written.etag ?? crypto.randomUUID(),
          created_at: now,
          updated_at: now,
          deleted_at: null,
        })
        .statement(),
      db
        .table("storage_entries")
        .insert({
          id,
          storage_key: params.storageKey,
          entry_kind: "file",
          object_key: objectKey,
          mount_key: params.mountKey,
          logical_path: params.logicalPath,
          delivery_path: params.deliveryPath,
          visibility: params.visibility,
          asset_type: params.assetType,
          asset_state: "ready",
          created_at: now,
          updated_at: now,
          deleted_at: null,
        })
        .statement(),
    ]);
  } catch (error) {
    await storage.delete(objectKey);
    throw error;
  }
  return id;
}
async function finalizePhysicalDelete(
  database: Database,
  storage: Storage,
  entryId: string,
  objectKey: string,
): Promise<boolean> {
  try {
    await storage.delete(objectKey);
    const db = orm(database);
    await db
      .table("storage_entries")
      .where("id", entryId)
      .whereIn("physical_delete_status", ["pending", "failed"])
      .update({
        physical_delete_status: "deleted",
        physical_delete_error: null,
        updated_at: new Date().toISOString(),
      })
      .run();
    return true;
  } catch (error) {
    const db = orm(database);
    await db
      .table("storage_entries")
      .where("id", entryId)
      .whereIn("physical_delete_status", ["pending", "failed"])
      .update({
        physical_delete_status: "failed",
        physical_delete_error: errorMessage(error),
        updated_at: new Date().toISOString(),
      })
      .run();
    return false;
  }
}
function errorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.length > 500 ? message.slice(0, 500) : message;
}
function chunk<T>(items: readonly T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let index = 0; index < items.length; index += size)
    chunks.push(items.slice(index, index + size));
  return chunks;
}
async function batchInChunks(
  database: Database,
  statements: readonly DatabaseStatement[],
  size = DIRECTORY_STATEMENT_CHUNK_SIZE,
) {
  for (const part of chunk(statements, size)) await database.batch(part);
}
async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  task: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let cursor = 0;
  async function worker() {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await task(items[index]!);
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(concurrency, items.length) }, worker),
  );
  return results;
}
async function sha256Hex(bytes: Uint8Array) {
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-256", Uint8Array.from(bytes)),
  );
  return [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
function normalizeChecksum(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || !/^[a-f0-9]{64}$/i.test(value))
    throw new TypeError("Invalid Storage checksumSha256");
  return value.toLowerCase();
}
function normalizeAssetType(value: unknown) {
  const result = value ?? "binary";
  if (
    !["binary", "image", "video", "audio", "document"].includes(String(result))
  )
    throw new TypeError("Invalid Storage asset type");
  return result as "binary" | "image" | "video" | "audio" | "document";
}
export async function readStorageEntry(database: Database, id: string) {
  const db = orm(database);
  const row = await db
    .table("storage_entries")
    .as("e")
    .selectRaw("e.*,o.content_type,o.size,o.checksum_sha256,o.etag")
    .joinRaw(
      "left join storage_objects o on o.storage_key=e.storage_key and o.object_key=e.object_key and o.deleted_at is null",
    )
    .whereRaw("e.id=? and e.deleted_at is null", id)
    .first<EntryRow>();
  return row ? mapEntry(row) : undefined;
}

export async function listStorageEntriesByIds(database: Database, ids: readonly string[]) {
  const entries: StorageCatalogEntry[] = [];
  const unique = [...new Set(ids)];
  const db = orm(database);
  for (let offset = 0; offset < unique.length; offset += 80) {
    const chunk = unique.slice(offset, offset + 80);
    const listed = await db
      .table("storage_entries")
      .as("e")
      .selectRaw("e.*,o.content_type,o.size,o.checksum_sha256,o.etag")
      .joinRaw(
        "left join storage_objects o on o.storage_key=e.storage_key and o.object_key=e.object_key and o.deleted_at is null",
      )
      .whereRaw(`e.deleted_at is null and e.id in (${chunk.map(() => "?").join(",")})`)
      .statement(...chunk)
      .all<EntryRow>();
    entries.push(...listed.results.map(mapEntry));
  }
  return entries;
}

export type StorageDeliveryRow = Readonly<{
  delivery_id: string | null;
  delivery_storage_key: string | null;
  delivery_mount_key: string | null;
  delivery_logical_path: string | null;
  delivery_path: string | null;
  delivery_visibility: StorageCatalogEntry["visibility"];
  delivery_size?: number | string | null;
}>;

export type StorageDeliveryEntry = Pick<StorageCatalogEntry, "storageKey" | "mountKey" | "logicalPath" | "deliveryPath" | "visibility" | "size">;

export function withStorageDelivery<Row extends Readonly<Record<string, unknown>>, Selected>(
  query: TableQuery<Row, Selected>, resourceId: Expression, eligible: Expression,
  ...fields: readonly (Expression | { expression: Expression; as: string })[]
) {
  const entryReference = new Expression(context => {
    const source = resourceId.render(context);
    return context.dialect === "mysql" ? `(${source} collate utf8mb4_0900_bin)` : source;
  });
  return query
    .join("storage_entries", "delivery_entry", expr.all(
      eligible, expr.eq(expr.col("delivery_entry.id"), entryReference), expr.isNull(expr.col("delivery_entry.deleted_at")),
    ), "left")
    .join("storage_objects", "delivery_object", expr.all(
      expr.eq(expr.col("delivery_object.storage_key"), expr.col("delivery_entry.storage_key")),
      expr.eq(expr.col("delivery_object.object_key"), expr.col("delivery_entry.object_key")),
      expr.isNull(expr.col("delivery_object.deleted_at")),
    ), "left")
    .project(...fields, ...["id", "storage_key", "mount_key", "logical_path", "visibility"].map(name => ({
      expression: expr.col("delivery_entry." + name),
      as: "delivery_" + name,
    })), expr.col("delivery_entry.delivery_path"), { expression: expr.col("delivery_object.size"), as: "delivery_size" });
}

export function storageDeliveryFromRow(row: StorageDeliveryRow): StorageDeliveryEntry | undefined {
  if (!row.delivery_id) return undefined;
  return {
    storageKey: row.delivery_storage_key ?? "",
    mountKey: row.delivery_mount_key ?? "",
    logicalPath: row.delivery_logical_path ?? "",
    deliveryPath: row.delivery_path,
    visibility: row.delivery_visibility,
    size: row.delivery_size === undefined ? null : Number(row.delivery_size),
  };
}

export async function findPublicMountedStorageEntry(
  database: Database,
  input: Readonly<{ id: string; mountKey: string }>,
) {
  const db = orm(database);
  const row = await db
    .table("storage_entries")
    .as("e")
    .selectRaw("e.*,o.content_type,o.size,o.checksum_sha256,o.etag")
    .joinRaw(
      "left join storage_objects o on o.storage_key=e.storage_key and o.object_key=e.object_key and o.deleted_at is null",
    )
    .whereRaw(
      "e.id=? and e.mount_key=? and e.visibility='public' and e.deleted_at is null",
      input.id,
      input.mountKey,
    )
    .first<EntryRow>();
  return row ? mapEntry(row) : undefined;
}

export async function findReadyPublicStorageEntry(
  database: Database,
  input: Readonly<{ id: string; storageKey: string; mountKey: string }>,
) {
  const db = orm(database);
  return db
    .table("storage_entries")
    .select("id")
    .where("id", input.id)
    .where("storage_key", input.storageKey)
    .where("mount_key", input.mountKey)
    .where("visibility", "public")
    .where("asset_state", "ready")
    .whereNull("deleted_at")
    .first<{ id: string }>();
}

export type StorageCatalogEntry = {
  id: string;
  storageKey: string;
  entryKind: "directory" | "file";
  objectKey: string | null;
  mountKey: string;
  logicalPath: string;
  deliveryPath: string | null;
  visibility: "public" | "private" | null;
  assetType: "binary" | "image" | "video" | "audio" | "document" | null;
  assetState: string | null;
  contentType: string | null;
  size: number | null;
  checksumSha256: string | null;
  etag: string | null;
  createdAt: string;
  updatedAt: string;
};

export function storagePathUpperBound(prefix: string) {
  const chars = Array.from(prefix);
  for (let index = chars.length - 1; index >= 0; index -= 1) {
    const code = chars[index]!.codePointAt(0)!;
    if (code < 0x10ffff) {
      chars[index] = String.fromCodePoint(code + 1);
      return chars.slice(0, index + 1).join("");
    }
  }
  return `${prefix}\u0000`;
}

export function storagePathRemainderIndex(prefix: string) {
  return Array.from(prefix).length + 1;
}

function mapEntry(row: EntryRow): StorageCatalogEntry {
  return {
    id: row.id,
    storageKey: row.storage_key,
    entryKind: row.entry_kind,
    objectKey: row.object_key ?? null,
    mountKey: row.mount_key,
    logicalPath: row.logical_path,
    deliveryPath: row.delivery_path ?? null,
    visibility: row.visibility ?? null,
    assetType: row.asset_type ?? null,
    assetState: row.asset_state ?? null,
    contentType: row.content_type ?? null,
    size: row.size === undefined ? null : Number(row.size),
    checksumSha256: row.checksum_sha256 ?? null,
    etag: row.etag ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
function normalizeVisibility(value: unknown): "public" | "private" {
  if (value !== "public" && value !== "private")
    throw new TypeError("Invalid Storage visibility");
  return value;
}
function resolveLogicalPath(
  current: string,
  input: Readonly<{
    logicalPath?: unknown;
    directory?: unknown;
    filename?: unknown;
  }>,
) {
  if (input.logicalPath !== undefined)
    return storageLogicalPath(input.logicalPath);
  const segments = current.split("/");
  const filename =
    input.filename === undefined
      ? segments.at(-1)!
      : storageFileName(input.filename);
  const directory =
    input.directory === undefined
      ? segments.slice(0, -1).join("/")
      : input.directory === ""
        ? ""
        : storageLogicalPath(input.directory);
  return storageLogicalPath(directory ? `${directory}/${filename}` : filename);
}
function storageFileName(value: unknown) {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    value.length > 255 ||
    value.includes("/") ||
    value.includes("\\") ||
    value === "." ||
    value === ".."
  )
    throw new TypeError("Invalid Storage filename");
  return value.trim();
}
function copyLogicalPath(path: string) {
  const parts = path.split("/"),
    filename = parts.pop()!,
    dot = filename.lastIndexOf("."),
    copied =
      dot > 0
        ? `${filename.slice(0, dot)}-copy${filename.slice(dot)}`
        : `${filename}-copy`;
  return [...parts, copied].join("/");
}
function assertDirectoryMove(source: string, target: string) {
  if (target.startsWith(`${source}/`))
    throw new TypeError("Storage directory cannot be moved into itself");
}
function replacePathPrefix(path: string, source: string, target: string) {
  return path === source ? target : `${target}${path.slice(source.length)}`;
}
async function findDirectoryEntries(
  database: Database,
  storageKey: string,
  mountKey: string,
  directory: string,
) {
  const db = orm(database);
  const rows = await db
    .table("storage_entries")
    .selectRaw("id,logical_path,object_key,delivery_path")
    .whereRaw(
      "storage_key=? and mount_key=? and deleted_at is null and (logical_path=? or instr(logical_path, ?)=1)",
      storageKey,
      mountKey,
      directory,
      `${directory}/`,
    )
    .orderByRaw("length(logical_path) desc")
    .getResult<Pick<EntryRow, "id" | "logical_path" | "object_key" | "delivery_path">>();
  return rows.results;
}
