import { fromExpression } from "@platform/database/clauses.ts";
import { orm } from "@platform/database/builder.ts";
import { expr } from "@platform/database/expression.ts";
import type { AppContext } from "../app/context.ts";
import { isDatabaseConstraintError } from "../database/error.ts";
import type { RequestContext } from "../route/controller.ts";
import type { Database } from "@platform/capability/contracts.ts";
import { allocateStoragePaths } from "./allocate.ts";
import { notifyStoragePublicationChanged } from "./publication.ts";
import { createStorageCatalog, StorageCatalogNotFoundError } from "./catalog.ts";
import type { Storage } from "./contracts.ts";
import { publishedStorageAddress, storagePublicUrl } from "./public-url.ts";
import {
  createStorageReadUrl,
  readDisposition,
  readPurpose,
  resolveReadExpiry,
  storageReadUrlPurpose,
  type StorageReadDisposition,
  type StorageReadPurpose,
} from "./read-url.ts";
import { StorageUploadError } from "./upload-session.ts";
import { StorageUploadTicketError, storageInstanceKey, storageLogicalPath, storageMountKey } from "./upload-ticket.ts";
import { storageValidator } from "./validator.ts";

type StorageApp = AppContext & {
  database(): Promise<Database>;
  storage(): Promise<Storage>;
};

export async function browseAdminStorageCatalog(ctx: RequestContext) {
  requireAdmin(ctx);
  const query = ctx.parse(storageValidator.browseQuery, ctx.query, "query");
  try {
    const catalog = await openCatalog(ctx);
    const listed = await catalog.browse({
      storageKey: query.storageKey,
      mountKey: query.mountKey,
      directory: query.directory,
      keyword: query.keyword,
      visibility: query.visibility,
      limit: boundedLimit(query.limit, 500),
      offset: boundedOffset(query.offset),
      direct: query.direct === "true",
    });
    return ctx.json({ ...listed, items: listed.items.map((item) => publishEntry(ctx, item)) });
  } catch (error) {
    failStorage(ctx, error);
  }
}

export async function readAdminStorageEntry(ctx: RequestContext) {
  requireAdmin(ctx);
  const query = ctx.parse(storageValidator.entryRead, ctx.query, "query");
  try {
    const catalog = await openCatalog(ctx);
    const entry = await catalog.getById(query.id);
    if (!entry) throw new StorageCatalogNotFoundError("Storage object not found");
    return ctx.json(publishEntry(ctx, entry));
  } catch (error) {
    failStorage(ctx, error);
  }
}

export async function listAdminStorageMounts(ctx: RequestContext) {
  requireAdmin(ctx);
  const query = ctx.parse(storageValidator.mountQuery, ctx.query, "query");
  try {
    const database = await appOf(ctx).database();
    const storageKey = storageInstanceKey(query.storageKey);
    const db = orm(database);
    const rows = await db
      .table("storage_entries")
      .distinct()
      .project(expr.col("mount_key"))
      .where(
        expr.all(expr.eq(expr.col("storage_key"), storageKey), expr.isNull(expr.col("deleted_at"))),
      )
      .orderBy("mount_key")
      .getResult<{ mount_key: string }>();
    const byKey = new Map<string, StorageMount>();
    byKey.set("public", { key: "public", label: "Public", kind: "public" });
    for (const row of rows.results) {
      if (!byKey.has(row.mount_key)) byKey.set(row.mount_key, storageMountOption(row.mount_key));
    }
    const mounts = [
      byKey.get("public")!,
      ...[...byKey.values()]
        .filter((item) => item.key !== "public")
        .sort((left, right) => left.label.localeCompare(right.label)),
    ];
    return ctx.json({ mounts });
  } catch (error) {
    failStorage(ctx, error);
  }
}

export async function createAdminStorageDirectory(ctx: RequestContext) {
  requireAdmin(ctx);
  const body = ctx.parse(storageValidator.directoryCreate, ctx.body ?? {}, "body");
  try {
    const catalog = await openCatalog(ctx);
    const entry = await catalog.createDirectory({
      storageKey: body.storageKey,
      mountKey: body.mountKey,
      directory: body.directory,
      name: body.name,
      visibility: body.visibility ?? "private",
    });
    if (!entry) throw new StorageCatalogNotFoundError("Storage catalog entry was not materialized");
    return ctx.json(publishEntry(ctx, entry));
  } catch (error) {
    failStorage(ctx, error);
  }
}

export async function renameAdminStorageDirectory(ctx: RequestContext) {
  requireAdmin(ctx);
  const body = ctx.parse(storageValidator.directoryRename, ctx.body ?? {}, "body");
  try {
    const catalog = await openCatalog(ctx);
    const { entryIds, ...result } = await catalog.renameDirectory(body);
    await notifyStoragePublicationChanged(await ctx.app.database(), await ctx.app.cache(), entryIds, ctx.app);
    return ctx.json(result);
  } catch (error) {
    failStorage(ctx, error);
  }
}

export async function deleteAdminStorageDirectory(ctx: RequestContext) {
  requireAdmin(ctx);
  const body = ctx.parse(storageValidator.directoryDelete, ctx.body ?? {}, "body");
  try {
    const catalog = await openCatalog(ctx);
    const { objectKeys: _objectKeys, entryIds, ...result } = await catalog.deleteDirectory(body);
    await notifyStoragePublicationChanged(await ctx.app.database(), await ctx.app.cache(), entryIds, ctx.app);
    return ctx.json(result);
  } catch (error) {
    failStorage(ctx, error);
  }
}

export async function updateAdminStorageEntry(ctx: RequestContext) {
  requireAdmin(ctx);
  const body = ctx.parse(storageValidator.entryUpdate, ctx.body ?? {}, "body");
  try {
    const catalog = await openCatalog(ctx);
    const entry = await catalog.updateEntry(body);
    if (!entry) throw new StorageCatalogNotFoundError("Storage catalog entry was not materialized");
    await notifyStoragePublicationChanged(await ctx.app.database(), await ctx.app.cache(), [entry.id], ctx.app);
    return ctx.json(publishEntry(ctx, entry));
  } catch (error) {
    failStorage(ctx, error);
  }
}

export async function copyAdminStorageEntry(ctx: RequestContext) {
  requireAdmin(ctx);
  const body = ctx.parse(storageValidator.entryCopy, ctx.body ?? {}, "body");
  try {
    const app = appOf(ctx);
    const catalog = createStorageCatalog(await app.database(), await app.storage());
    const source = await catalog.getByObjectKey(body.storageKey, body.sourceObjectKey);
    if (!source) throw new StorageCatalogNotFoundError("Storage object not found");
    const requested = requestedCopyPath(source.logicalPath, body);
    const requestedDelivery = storageLogicalPath(body.deliveryPath ?? requested);
    const mountKey = storageMountKey(body.mountKey ?? source.mountKey);
    const paths = body.deliveryPathConflict === "random-suffix"
      ? await allocateStoragePaths(
          await app.database(),
          source.storageKey,
          mountKey,
          requested,
          requestedDelivery,
        )
      : { logicalPath: requested, deliveryPath: requestedDelivery };
    const entry = await catalog.copyEntry({
      storageKey: source.storageKey,
      sourceObjectKey: body.sourceObjectKey,
      mountKey,
      logicalPath: paths.logicalPath,
      deliveryPath: paths.deliveryPath,
      visibility: body.visibility,
    });
    if (!entry) throw new StorageCatalogNotFoundError("Storage catalog entry was not materialized");
    return ctx.json(publishEntry(ctx, entry));
  } catch (error) {
    failStorage(ctx, error);
  }
}

export async function deleteAdminStorageObject(ctx: RequestContext) {
  requireAdmin(ctx);
  const body = ctx.parse(storageValidator.objectDelete, ctx.body ?? {}, "body");
  try {
    const catalog = await openCatalog(ctx);
    const entry = await catalog.deleteObject(body.storageKey, body.objectKey);
    if (!entry?.objectKey) throw new StorageCatalogNotFoundError("Storage object not found");
    await notifyStoragePublicationChanged(await ctx.app.database(), await ctx.app.cache(), [entry.id], ctx.app);
    return ctx.json({ objectKey: entry.objectKey, deleted: true as const });
  } catch (error) {
    failStorage(ctx, error);
  }
}

export async function createAdminStorageReadUrl(ctx: RequestContext) {
  requireAdmin(ctx);
  const body = ctx.parse(storageValidator.readUrlCreate, ctx.body ?? {}, "body");
  try {
    return ctx.json(await issueReadUrl(ctx, body));
  } catch (error) {
    failStorage(ctx, error);
  }
}

export async function createAdminStorageReadUrls(ctx: RequestContext) {
  requireAdmin(ctx);
  const body = ctx.parse(storageValidator.readUrlsCreate, ctx.body ?? {}, "body");
  try {
    const urls = [];
    for (const deliveryPath of body.deliveryPaths) {
      urls.push(await issueReadUrl(ctx, { ...body, deliveryPath }));
    }
    return ctx.json(urls);
  } catch (error) {
    failStorage(ctx, error);
  }
}

export async function issueAdminStorageUploadTicket(ctx: RequestContext) {
  requireAdmin(ctx);
  const body = ctx.parse(storageValidator.uploadTicket, ctx.body ?? {}, "body");
  try {
    const storage = await appOf(ctx).storage();
    const ticket = await storage.uploadTickets.create({
      subject: "admin.storage",
      storageKey: body.storageKey,
      maxFileSize: body.maxFileSize,
      ...(body.ttlSeconds === undefined ? { ttlSeconds: 300 } : { ttlSeconds: body.ttlSeconds }),
    });
    return ctx.json({ token: ticket.token, expiresAt: ticket.expiresAt });
  } catch (error) {
    failStorage(ctx, error);
  }
}

export async function readAdminStorageRuntime(ctx: RequestContext) {
  requireAdmin(ctx);
  const query = ctx.parse(storageValidator.runtimeQuery, ctx.query, "query");
  try {
    await appOf(ctx).storage();
  } catch {
    return ctx.json(emptyRuntime());
  }
  try {
    const database = await appOf(ctx).database();
    return ctx.json(await readDiagnostics(database, query));
  } catch (error) {
    failStorage(ctx, error);
  }
}

async function issueReadUrl(
  ctx: RequestContext,
  input: Readonly<{
    storageKey?: string;
    deliveryPath: string;
    visibility?: "public" | "private";
    purpose: StorageReadPurpose;
    disposition?: StorageReadDisposition;
    expiresAt?: string;
    ttlSeconds?: number;
  }>,
) {
  const app = appOf(ctx);
  const storage = await app.storage();
  const catalog = createStorageCatalog(await app.database(), storage);
  const storageKey = storageInstanceKey(input.storageKey);
  const deliveryPath = storageLogicalPath(input.deliveryPath);
  const purpose = readPurpose(input.purpose);
  const disposition = readDisposition(input.disposition, purpose);
  const expiresAt = resolveReadExpiry(input.expiresAt, input.ttlSeconds);
  const visibility = input.visibility === "public" ? "public" : "private";
  const entry = await catalog.getByDeliveryPath(deliveryPath, storageKey, visibility);
  if (!entry) throw new StorageCatalogNotFoundError("Storage object not found");
  const url = entry.visibility === "public"
    ? storagePublicUrl(storageKey, deliveryPath)
    : await createStorageReadUrl({
        storageKey,
        deliveryPath,
        visibility: "private",
        purpose,
        disposition,
        expiresAt,
        sign: async (canonical) => (await ctx.app.crypto()).digest(canonical, storageReadUrlPurpose),
      });
  return { deliveryPath, disposition, expiresAt, purpose, url };
}

async function readDiagnostics(
  database: Database,
  input: Readonly<{ status?: string; storageKey?: string; limit?: string }>,
) {
  const limit = boundedLimit(input.limit, 50);
  const predicates: string[] = [];
  const values: unknown[] = [];
  if (input.status) {
    predicates.push("status=?");
    values.push(input.status);
  }
  if (input.storageKey) {
    predicates.push("storage_key=?");
    values.push(input.storageKey);
  }
  const where = predicates.length ? ` where ${predicates.join(" and ")}` : "";
  const db = orm(database);
  const now = new Date().toISOString();
  const [objects, entries, statuses, sessions] = await Promise.all([
    db
      .table("storage_objects")
      .selectRaw("count(*) as count, coalesce(sum(1.0 * size), 0) as bytes")
      .whereRaw("deleted_at is null")
      .statement()
      .first<Record<string, unknown>>(),
    db
      .table("storage_entries")
      .project(
        { expression: expr.aggregate("count"), as: "count" },
        {
          expression: expr.aggregate(
            "sum",
            expr.choose(expr.eq(expr.col("entry_kind"), "file"), expr.number(1), expr.number(0)),
          ),
          as: "files",
        },
        {
          expression: expr.aggregate(
            "sum",
            expr.choose(expr.eq(expr.col("entry_kind"), "directory"), expr.number(1), expr.number(0)),
          ),
          as: "folders",
        },
      )
      .where(expr.isNull(expr.col("deleted_at")))
      .first<Record<string, unknown>>(),
    db
      .table("storage_upload_sessions")
      .selectRaw("status, count(*) as count, sum(case when expires_at <= ? then 1 else 0 end) as expired")
      .groupByRaw("status")
      .orderByRaw("status")
      .statement(now)
      .all<{ status: string; count: unknown; expired: unknown }>(),
    db
      .table(fromExpression(`storage_upload_sessions${where}`))
      .selectRaw(
        "id,ticket_id,storage_key,object_key,mount_key,logical_path,delivery_path,asset_type,content_type,transport,upload_mode,size_bytes,checksum_sha256,part_size,visibility,status,expires_at,created_at,updated_at",
      )
      .orderByRaw("created_at desc,id desc")
      .limitRaw("?")
      .statement(...values, limit)
      .all<Record<string, unknown>>(),
  ]);
  const byStatus = statuses.results.map((row) => ({
    status: row.status,
    count: Number(row.count ?? 0),
  }));
  const pending = statuses.results.filter(({ status }) => status === "pending" || status === "cleanup_pending");
  const bytes = Number(objects?.bytes ?? 0);
  return {
    available: true,
    checkedAt: now,
    summary: {
      objects: Number(objects?.count ?? 0),
      bytes: Number.isSafeInteger(bytes) && bytes >= 0 ? bytes : null,
      entries: Number(entries?.count ?? 0),
      files: Number(entries?.files ?? 0),
      folders: Number(entries?.folders ?? 0),
      uploadSessions: byStatus.reduce((sum, row) => sum + row.count, 0),
      pending: pending.reduce((sum, row) => sum + Number(row.count ?? 0), 0),
      expiredPending: pending.reduce((sum, row) => sum + Number(row.expired ?? 0), 0),
    },
    byStatus,
    sessions: sessions.results.flatMap(mapSession),
  };
}

function mapSession(row: Readonly<Record<string, unknown>>) {
  const uploadMode = row.upload_mode;
  const visibility = row.visibility;
  const status = row.status;
  if (
    (uploadMode !== "single" && uploadMode !== "multipart") ||
    (visibility !== "public" && visibility !== "private") ||
    (status !== "pending" && status !== "cleanup_pending" && status !== "completed" && status !== "aborted") ||
    typeof row.id !== "string" ||
    typeof row.storage_key !== "string" ||
    typeof row.mount_key !== "string" ||
    typeof row.logical_path !== "string" ||
    typeof row.delivery_path !== "string" ||
    typeof row.expires_at !== "string" ||
    typeof row.created_at !== "string" ||
    typeof row.updated_at !== "string"
  ) {
    return [];
  }
  return [{
    id: row.id,
    ...(typeof row.ticket_id === "string" ? { ticketId: row.ticket_id } : { ticketId: null }),
    storageKey: row.storage_key,
    ...(typeof row.object_key === "string" ? { objectKey: row.object_key } : {}),
    mountKey: row.mount_key,
    logicalPath: row.logical_path,
    deliveryPath: row.delivery_path,
    ...(typeof row.asset_type === "string" ? { assetType: row.asset_type } : {}),
    ...(typeof row.content_type === "string" ? { contentType: row.content_type } : {}),
    ...(typeof row.transport === "string" ? { transport: row.transport } : {}),
    uploadMode,
    sizeBytes: row.size_bytes === null || row.size_bytes === undefined ? null : Number(row.size_bytes),
    checksumSha256: typeof row.checksum_sha256 === "string" ? row.checksum_sha256 : null,
    partSize: row.part_size === null || row.part_size === undefined ? null : Number(row.part_size),
    visibility,
    status,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }];
}

function emptyRuntime() {
  return {
    available: false,
    checkedAt: new Date().toISOString(),
    summary: {
      objects: 0,
      bytes: 0,
      entries: 0,
      files: 0,
      folders: 0,
      uploadSessions: 0,
      pending: 0,
      expiredPending: 0,
    },
    byStatus: [],
    sessions: [],
  };
}

function publishEntry<T extends { entryKind: string; visibility: string | null; deliveryPath: string | null }>(
  ctx: RequestContext,
  entry: T,
) {
  if (entry.entryKind !== "file" || entry.visibility !== "public" || !entry.deliveryPath) return entry;
  return {
    ...entry,
    publishedUrl: publishedStorageAddress(ctx.app.configuration.publicStorageBase, entry.deliveryPath),
  };
}

function requestedCopyPath(
  sourceLogicalPath: string,
  input: Readonly<{ logicalPath?: string; directory?: string; filename?: string }>,
) {
  if (input.logicalPath?.trim()) return storageLogicalPath(input.logicalPath);
  const parts = sourceLogicalPath.split("/");
  const filename = input.filename?.trim() || parts.at(-1) || sourceLogicalPath;
  const directory = input.directory === undefined
    ? parts.slice(0, -1).join("/")
    : input.directory.trim()
      ? storageLogicalPath(input.directory)
      : "";
  return storageLogicalPath(directory ? `${directory}/${filename}` : filename);
}

type StorageMount = {
  key: string;
  label: string;
  kind: "public" | "site";
  siteId?: string;
};

function storageMountOption(mountKey: string): StorageMount {
  if (mountKey === "public") return { key: "public", label: "Public", kind: "public" };
  if (mountKey === "asset") return { key: "asset", label: "Asset", kind: "site" };
  return { key: mountKey, label: mountKey, kind: "site" };
}

function boundedOffset(value: string | undefined) {
  if (value === undefined) return 0;
  const offset = Number(value);
  if (!Number.isSafeInteger(offset) || offset < 0) throw new TypeError("Invalid Storage offset");
  return offset;
}

function boundedLimit(value: string | undefined, fallback: number) {
  if (value === undefined) return fallback;
  const limit = Number(value);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) {
    throw new TypeError("Invalid Storage limit");
  }
  return limit;
}

async function openCatalog(ctx: RequestContext) {
  const app = appOf(ctx);
  return createStorageCatalog(await app.database(), await app.storage());
}

function appOf(ctx: RequestContext) {
  return ctx.app as StorageApp;
}

function requireAdmin(ctx: RequestContext) {
  const auth = ctx.state.auth;
  if (!auth || auth.audience !== "admin") {
    ctx.fail(401, "auth_session_invalid", "Authentication is invalid");
  }
}

function failStorage(ctx: RequestContext, error: unknown): never {
  if (error instanceof StorageCatalogNotFoundError) ctx.fail(404, "storage_not_found", error.message);
  if (error instanceof StorageUploadTicketError) ctx.fail(403, "storage_access_denied", error.message);
  if (error instanceof StorageUploadError) ctx.fail(409, "storage_upload", error.message);
  if (isDatabaseConstraintError(error, "unique")) {
    ctx.fail(409, "storage_conflict", "Storage logical path or delivery path already exists");
  }
  if (error instanceof TypeError || error instanceof SyntaxError) {
    ctx.fail(400, "storage_validation_failed", error.message);
  }
  throw error;
}
