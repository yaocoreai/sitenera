import { orm } from "@platform/database/builder.ts";
import type { Database, DatabaseStatement } from "@platform/capability/contracts.ts";
import type { Storage } from "./contracts.ts";
import { storageLogicalPath } from "./upload-ticket.ts";

export const systemStorageKey = "default";
export const systemMountKey = "sys";

const liveEntry = "storage_key=? and mount_key=? and logical_path=? and deleted_at is null";

export async function translationLogicalPath(locale: string, key: string) {
  const name = `${encodeCatalogSegment(key)}.json`;
  const readable = `translation/${locale}/${name}`;
  if (readable.length <= 512) return storageLogicalPath(readable);
  const digest = await sha256Hex(`${locale}\0${key}`);
  return storageLogicalPath(`translation/${locale}/_/${digest}.json`);
}

function encodeCatalogSegment(value: string) {
  return value.replaceAll("%", "%25").replaceAll("/", "%2F").replaceAll("\\", "%5C");
}

export function mountSystemObject(
  database: Database,
  input: Readonly<{
    logicalPath: string;
    objectKey: string;
    size: number;
    checksumSha256: string;
    etag: string;
    now: string;
    liveSql: string;
    liveValues: readonly unknown[];
  }>,
): DatabaseStatement[] {
  const systemObject =
    "substr(object_key, 1, 17) = '_sys/translation/'";
  const db = orm(database);
  const statements: DatabaseStatement[] = [
    db
      .table("storage_objects")
      .insertUsing(
        [
          "id",
          "storage_key",
          "object_key",
          "content_type",
          "size",
          "checksum_sha256",
          "etag",
          "created_at",
          "updated_at",
          "deleted_at",
        ],
        `select ?,?,?,?,?,?,?,?,?,null from (select 1) as storage_guard where ${input.liveSql}`,
      )
      .statement(
        crypto.randomUUID(),
        systemStorageKey,
        input.objectKey,
        "application/json",
        input.size,
        input.checksumSha256,
        input.etag,
        input.now,
        input.now,
        ...input.liveValues,
      ),
    db
      .table("storage_objects")
      .updateRaw("deleted_at=?,updated_at=?")
      .whereRaw(
        `storage_key=? and deleted_at is null and object_key in ( select object_key from storage_entries where ${liveEntry} and ${systemObject} ) and ${input.liveSql}`,
      )
      .statement(
        input.now,
        input.now,
        systemStorageKey,
        systemStorageKey,
        systemMountKey,
        input.logicalPath,
        ...input.liveValues,
      ),
    db
      .table("storage_entries")
      .updateRaw("object_key=?,updated_at=?")
      .whereRaw(`${liveEntry} and ${systemObject} and ${input.liveSql}`)
      .statement(
        input.objectKey,
        input.now,
        systemStorageKey,
        systemMountKey,
        input.logicalPath,
        ...input.liveValues,
      ),
    db
      .table("storage_entries")
      .insertUsing(
        [
          "id",
          "storage_key",
          "entry_kind",
          "object_key",
          "mount_key",
          "logical_path",
          "delivery_path",
          "visibility",
          "asset_type",
          "asset_state",
          "created_at",
          "updated_at",
          "deleted_at",
        ],
        `select ?,?,'file',?,?,?,null,'private','document','ready',?,?,null from (select 1) as storage_guard where not exists (select 1 from storage_entries where ${liveEntry}) and ${input.liveSql}`,
      )
      .statement(
        crypto.randomUUID(),
        systemStorageKey,
        input.objectKey,
        systemMountKey,
        input.logicalPath,
        input.now,
        input.now,
        systemStorageKey,
        systemMountKey,
        input.logicalPath,
        ...input.liveValues,
      ),
  ];
  statements.push(
    db
      .table("storage_entries")
      .insertUsing(
        [
          "id",
          "storage_key",
          "entry_kind",
          "object_key",
          "mount_key",
          "logical_path",
          "delivery_path",
          "visibility",
          "asset_type",
          "asset_state",
          "created_at",
          "updated_at",
          "deleted_at",
        ],
        `select ?,?,'file',?,?,?,null,'private','document','ready',?,?,null from (select 1) as storage_guard where ${input.liveSql} and not exists (select 1 from storage_entries where ${liveEntry} and object_key=?)`,
      )
      .statement(
        crypto.randomUUID(),
        systemStorageKey,
        input.objectKey,
        systemMountKey,
        input.logicalPath,
        input.now,
        input.now,
        ...input.liveValues,
        systemStorageKey,
        systemMountKey,
        input.logicalPath,
        input.objectKey,
      ),
  );
  return statements;
}

export async function releaseSystemObject(database: Database, storage: Storage, objectKey: string) {
  const now = new Date().toISOString();
  const db = orm(database);
  const entry = await db
    .table("storage_entries")
    .select("id")
    .where("storage_key", systemStorageKey)
    .where("object_key", objectKey)
    .whereNull("deleted_at")
    .limit(1)
    .first<{ id: string }>();
  if (!entry) {
    const db = orm(database);
    await db
      .table("storage_objects")
      .where("storage_key", systemStorageKey)
      .where("object_key", objectKey)
      .whereNull("deleted_at")
      .update({ deleted_at: now, updated_at: now })
      .run();
    await storage.delete(objectKey);
    return;
  }
  await database.batch([
    db
      .table("storage_entries")
      .where("id", entry.id)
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
      .where("storage_key", systemStorageKey)
      .where("object_key", objectKey)
      .whereNull("deleted_at")
      .update({ deleted_at: now, updated_at: now })
      .statement(),
  ]);
  try {
    await storage.delete(objectKey);
  } catch (error) {
    const db = orm(database);
    await db
      .table("storage_entries")
      .where("id", entry.id)
      .whereIn("physical_delete_status", ["pending", "failed"])
      .update({
        physical_delete_status: "failed",
        physical_delete_error: errorMessage(error),
        updated_at: new Date().toISOString(),
      })
      .run();
    throw error;
  }
  await db
    .table("storage_entries")
    .where("id", entry.id)
    .whereIn("physical_delete_status", ["pending", "failed"])
    .update({
      physical_delete_status: "deleted",
      physical_delete_error: null,
      updated_at: new Date().toISOString(),
    })
    .run();
}

function errorMessage(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return message.length > 500 ? message.slice(0, 500) : message;
}

async function sha256Hex(value: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
