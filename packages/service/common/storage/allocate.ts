import { orm } from "@platform/database/builder.ts";
import type { Database } from "@platform/capability/contracts.ts";
import { StorageUploadError } from "./upload-session.ts";

export async function allocateStoragePaths(
  database: Database,
  storageKey: string,
  mountKey: string,
  requestedLogicalPath: string,
  requestedDeliveryPath: string,
  ignoreTicketId?: string,
) {
  const ticketId = ignoreTicketId ?? "";
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const suffix = attempt === 0 ? null : crypto.randomUUID().slice(0, 8);
    const logicalPath = suffix
      ? withRandomSuffix(requestedLogicalPath, suffix)
      : requestedLogicalPath;
    const deliveryPath = suffix
      ? withRandomSuffix(requestedDeliveryPath, suffix)
      : requestedDeliveryPath;
    const db = orm(database);
    const row = await db.table().selectRaw("exists(select 1 from storage_entries where storage_key=? and mount_key=? and logical_path=? and deleted_at is null) as logical_entry_occupied,\n          exists(select 1 from storage_entries where storage_key=? and delivery_path=? and deleted_at is null) as delivery_entry_occupied,\n          exists(select 1 from storage_upload_sessions where storage_key=? and mount_key=? and logical_path=? and status in ('pending','cleanup_pending') and ifnull(ticket_id,'')!=?) as logical_upload_occupied,\n          exists(select 1 from storage_upload_sessions where storage_key=? and delivery_path=? and status in ('pending','cleanup_pending') and ifnull(ticket_id,'')!=?) as delivery_upload_occupied", storageKey, mountKey, logicalPath, storageKey, deliveryPath, storageKey, mountKey, logicalPath, ticketId, storageKey, deliveryPath, ticketId)
      .first<{
        logical_entry_occupied: number;
        delivery_entry_occupied: number;
        logical_upload_occupied: number;
        delivery_upload_occupied: number;
      }>();
    if (
      row &&
      !occupied(row.logical_entry_occupied) &&
      !occupied(row.delivery_entry_occupied) &&
      !occupied(row.logical_upload_occupied) &&
      !occupied(row.delivery_upload_occupied)
    ) {
      return { logicalPath, deliveryPath };
    }
  }
  throw new StorageUploadError("Could not allocate an available Storage upload path");
}

function occupied(value: number) {
  return Number(value) !== 0;
}

function withRandomSuffix(path: string, suffix: string) {
  const slash = path.lastIndexOf("/");
  const directory = slash >= 0 ? path.slice(0, slash + 1) : "";
  const filename = slash >= 0 ? path.slice(slash + 1) : path;
  const dot = filename.lastIndexOf(".");
  return dot > 0
    ? `${directory}${filename.slice(0, dot)}-${suffix}${filename.slice(dot)}`
    : `${directory}${filename}-${suffix}`;
}
