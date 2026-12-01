import { fromExpression } from "@platform/database/clauses.ts";
import { orm } from "@platform/database/builder.ts";
import { expr, increment } from "@platform/database/expression.ts";
import type { Cache, Database, DatabaseStatement } from "@platform/capability/contracts.ts";
import type { Storage } from "../../../common/storage/contracts.ts";
import { notifyStoragePublicationChanged } from "../../../common/storage/publication.ts";
import { createStorageCatalog, findPublicMountedStorageEntry, listStorageEntriesByIds, readStorageEntry, storagePathRemainderIndex, storagePathUpperBound, StorageCatalogNotFoundError, type StorageCatalogEntry } from "../../../common/storage/service.ts";
import "./publication.ts";
import { storageLogicalPath } from "../../../common/storage/service.ts";
import { publicStorageFileUrl, publishedStorageAddress, storagePublicUrl } from "../../../common/storage/service.ts";
import { createStorageUploadTicketService } from "../../../common/storage/service.ts";
import { isDatabaseConstraintError } from "../../../common/database/error.ts";
import type { CmsRecordStatus } from "@service/features/cms/contract/record-status.ts";
import type { CmsVisibility } from "@service/features/cms/contract/visibility.ts";
import { CmsConflictError, CmsNotFoundError, CmsValidationError, integer, status, text, uuid } from "../shared.ts";
import { cmsPosterAssetType, cmsStorageAssetType, cmsStoredAssetRole, cmsStoredAssetTypes, isCmsStoredAssetType, parseCmsReference } from "../value/resource-ref.ts";
import { siteFileContentReferencesAsset } from "../file/content.ts";
import { cmsSiteOwnerId } from "../site/document.ts";
import { requireOperationalSite } from "../site/lifecycle.ts";
import { hasFixedResourceReference } from "../entry/fixed-reference-index.ts";
import { prepareCmsTranslationRetirement, prepareCmsTranslationSource } from "../translation-sources.ts";
import {
  assetDirectoryDriverBrowsesStorage,
  assetDirectoryDriverDefinition,
  assetDirectoryDriverUsesVirtualFolders,
  assetProvider,
  assetProviderEditsLinkCopy,
  assetProviderUsesStorageCatalog,
  assetResourceDriverAddress,
  assetResourceCapabilities,
  deliveryFor,
  isNavigableLinkProvider,
  editorDeliveryUrl,
  normalizeResourceId,
  siteAssetSources,
  siteStorageMountKey,
  type AssetType,
} from "./providers.ts";

export { assetProvider, assetResourceDriverAddress };

function extensionResourceId(value: unknown, providerKey: string) {
  if (providerKey !== "site-link") return text(value, "resourceId", 2048)!;
  if (typeof value !== "string" || !value || value.length > 2048) throw new CmsValidationError("Invalid resourceId");
  return value;
}

type SourceRow = Readonly<{
  id: string;
  key: string;
  label: string;
  provider_key: string;
  resource_driver_key: string;
  directory_driver_key: string;
  connection_key: string | null;
  config_json: string;
  sort_order: number;
  status: CmsRecordStatus;
  revision: number;
  created_at: string;
  updated_at: string;
}>;

type ExtensionRow = Readonly<{
  id: string;
  source_id: string;
  resource_id: string;
  title: string | null;
  alt: string | null;
  remark: string | null;
  asset_type: AssetType;
  content_type: string | null;
  width: number | null;
  height: number | null;
  duration_seconds: number | null;
  published_at: string | null;
  poster_extension_id: string | null;
  status: CmsRecordStatus;
  revision: number;
  created_at: string;
  updated_at: string;
}>;

type StorageEntry = Readonly<{
  id: string;
  storage_key: string;
  entry_kind: "directory" | "file";
  object_key: string | null;
  mount_key: string;
  logical_path: string;
  delivery_path: string | null;
  visibility: CmsVisibility | null;
  asset_type: string | null;
  content_type: string | null;
  updated_at: string;
}>;

export function createCmsAssetService(
  database: Database,
  storage: Storage,
  cache: Cache,
  resources: Readonly<{ publicStorageBase?: string }> = {},
) {
  const catalog = createStorageCatalog(database, storage);
  const tickets = createStorageUploadTicketService(cache);
  return {
    async listSources(_siteIdInput?: string, statusInput?: string) {
      const siteId = await requireSite(database, cmsSiteOwnerId);
      await ensureSources(database, siteId);
      const db = orm(database);
      const rows = statusInput
        ? await db
          .table("cms_asset_sources")
          .where("status", status(statusInput))
          .orderBy("sort_order")
          .orderBy("key")
          .getResult<SourceRow>()
        : await db
          .table("cms_asset_sources")
          .orderBy("sort_order")
          .orderBy("key")
          .getResult<SourceRow>();
      return rows.results.map(mapSource);
    },
    async countAssets(_siteIdInput?: string) {
      const siteId = await requireSite(database, cmsSiteOwnerId);
      await ensureSources(database, siteId);
      const db = orm(database);
      const rows = await db
        .table("cms_asset_sources")
        .orderBy("sort_order")
        .orderBy("key")
        .getResult<SourceRow>();
      const totals = await Promise.all(rows.results.map((row) => countListedAssets(database, mapSource(row))));
      return { total: totals.reduce((sum, count) => sum + count, 0) };
    },
    async browse(sourceIdInput: string, input: Record<string, unknown>) {
      const source = await requireSource(database, sourceIdInput);
      const page = pageNumber(input.page, 1);
      const pageSize = pageNumber(input.pageSize, 50, 200);
      if (assetDirectoryDriverBrowsesStorage(source.directoryDriverKey)) return browseStorage(database, source, input, page, pageSize, resources.publicStorageBase);
      return browseVirtual(database, source, input, page, pageSize, resources.publicStorageBase);
    },
    async issueUploadTicket(sourceIdInput: string, input: Record<string, unknown>) {
      const source = await requireSource(database, sourceIdInput);
      if (!assetProviderUsesStorageCatalog(source.providerKey)) throw new CmsValidationError("Only the storage provider issues upload tickets");
      await requireOperationalSite(database, source.siteId);
      const config = source.config as { storageKey?: string; mountKey?: string };
      const maxFileSize = integer(input.maxFileSize, "maxFileSize", 1);
      const ticket = await tickets.create({
        subject: `cms-asset:${source.id}`,
        storageKey: config.storageKey ?? "default",
        mountKey: config.mountKey,
        ...(typeof input.pathPrefix === "string" && input.pathPrefix.trim() ? { logicalPathPrefix: input.pathPrefix } : {}),
        maxFileSize,
        visibility: input.visibility === "private" ? "private" : "public",
      });
      return { token: ticket.token, expiresAt: ticket.expiresAt };
    },
    async ensureStorage(input: Record<string, unknown>) {
      await requireOperationalSite(database, String(input.siteId ?? ""));
      const siteId = cmsSiteOwnerId;
      const source = await requireSource(database, String(input.sourceId ?? ""));
      if (!assetProviderUsesStorageCatalog(source.providerKey)) throw new CmsConflictError("Storage asset source does not belong to the site");
      const entry = await storageEntry(database, uuid(input.storageEntryId, "storageEntryId"));
      if (!entry || entry.entry_kind !== "file") throw new CmsNotFoundError("Storage entry not found");
      const config = source.config as { mountKey?: string };
      if (config.mountKey && entry.mount_key !== config.mountKey) throw new CmsConflictError("Storage entry belongs to another mount");
      const db = orm(database);
      const existing = await db
        .table("cms_asset_resource_extensions")
        .where("source_id", source.id)
        .where("resource_id", entry.id)
        .first<ExtensionRow>();
      const copySource = input.sourceStorageEntryId
        ? await db
          .table("cms_asset_resource_extensions")
          .where("source_id", source.id)
          .where("resource_id", uuid(input.sourceStorageEntryId, "sourceStorageEntryId"))
          .orderBy("created_at")
          .limit(1)
          .first<ExtensionRow>()
        : undefined;
      if (existing) {
        if (copySource && existing.alt && existing.alt === copySource.alt) {
          const lock = db.table("cms_asset_resource_extensions").where("id", existing.id).where("revision", existing.revision)
            .updateRaw("revision=revision").statement();
          await database.batch([lock, assetTranslationSource(database, existing.id, existing.revision, false, existing.alt, copySource.id)]);
        }
        return { assetId: existing.id, created: false, asset: await presentExtension(database, source, existing, entry, resources.publicStorageBase) };
      }
      const now = new Date().toISOString();
      const id = crypto.randomUUID();
      const assetType = cmsStorageAssetType(entry.asset_type, entry.content_type);
      const title = copySource?.title || entry.logical_path.split("/").at(-1) || entry.id;
      const insert = db
        .table("cms_asset_resource_extensions")
        .insert({
          id,
          source_id: source.id,
          resource_id: entry.id,
          title,
          alt: copySource?.alt ?? null,
          asset_type: assetType,
          content_type: entry.content_type,
          width: copySource?.width ?? null,
          height: copySource?.height ?? null,
          duration_seconds: copySource?.duration_seconds ?? null,
          published_at: copySource?.published_at ?? null,
          poster_extension_id: copySource?.poster_extension_id ?? null,
          status: copySource?.status ?? "active",
          revision: 1,
          created_at: now,
          updated_at: now,
        })
        .statement();
      await database.batch([insert, assetTranslationSource(database, id, 1, false, copySource?.alt, copySource?.id)]);
      const created = await requireExtension(database, id);
      return { assetId: id, created: true, asset: await presentExtension(database, source, created, entry, resources.publicStorageBase) };
    },
    async updateStorage(input: Record<string, unknown>) {
      const extension = await requireExtension(database, String(input.assetId ?? ""));
      const source = await requireSource(database, extension.source_id);
      await requireOperationalSite(database, source.siteId);
      const expected = integer(input.expectedRevision, "expectedRevision", 1);
      if (expected !== Number(extension.revision)) throw new CmsConflictError("CMS asset revision conflict");
      const entry = await storageEntry(database, extension.resource_id);
      if (!entry?.object_key) throw new CmsNotFoundError("Storage entry not found");
      if (String(input.expectedStorageUpdatedAt ?? "") !== entry.updated_at) throw new CmsConflictError("Storage asset revision conflict");
      if (input.posterExtensionId !== undefined) await posterId(database, source.siteId, input.posterExtensionId);
      assertStoragePath(input.logicalPath, "logicalPath");
      assertStoragePath(input.deliveryPath, "deliveryPath");
      if (input.logicalPath !== undefined || input.deliveryPath !== undefined || input.visibility !== undefined) {
        try {
          await catalog.updateEntry({
            storageKey: entry.storage_key,
            objectKey: entry.object_key,
            logicalPath: input.logicalPath,
            deliveryPath: input.deliveryPath,
            visibility: input.visibility,
          });
        } catch (error) {
          if (error instanceof StorageCatalogNotFoundError) throw new CmsNotFoundError("Storage entry not found");
          if (isDatabaseConstraintError(error, "unique")) throw new CmsConflictError("Storage path already exists");
          throw error;
        }
        await notifyStoragePublicationChanged(database, cache, [entry.id]);
      }
      await writeExtension(database, source, extension, input);
      const next = await requireExtension(database, extension.id);
      return presentExtension(database, source, next, await storageEntry(database, next.resource_id), resources.publicStorageBase);
    },
    async deleteStorage(input: Record<string, unknown>) {
      const extension = await requireExtension(database, String(input.assetId ?? ""));
      await requireOperationalSite(database, cmsSiteOwnerId);
      const expected = integer(input.expectedRevision, "expectedRevision", 1);
      if (expected !== Number(extension.revision)) throw new CmsConflictError("CMS asset revision conflict");
      const entry = await storageEntry(database, extension.resource_id);
      if (!entry?.object_key) throw new CmsNotFoundError("Storage entry not found");
      if (String(input.expectedStorageUpdatedAt ?? "") !== entry.updated_at) throw new CmsConflictError("Storage asset revision conflict");
      await assertAssetUnreferenced(database, cmsSiteOwnerId, extension.id);
      await notifyStoragePublicationChanged(database, cache, [entry.id]);
      await removeExtension(database, extension.id, expected);
      await catalog.deleteObject(entry.storage_key, entry.object_key);
      return { id: extension.id, deleted: true as const };
    },
    async createDirectory(sourceIdInput: string, input: Record<string, unknown>) {
      const source = await requireSource(database, sourceIdInput);
      if (!assetDirectoryDriverUsesVirtualFolders(source.directoryDriverKey)) throw new CmsValidationError("Directory driver does not use virtual folders");
      await requireOperationalSite(database, source.siteId);
      const name = directoryName(input.name);
      const parentId = input.parentId === undefined || input.parentId === null || input.parentId === "" ? null : uuid(input.parentId, "parentId");
      if (parentId) await requireDirectory(database, parentId, source.id);
      await assertDirectoryDepth(database, source.id, parentId, 1);
      const id = crypto.randomUUID();
      const now = new Date().toISOString();
      const copyName = input.copyName === true;
      for (let sequence = 0; sequence < (copyName ? 64 : 1); sequence += 1) {
        const nextName = copyDirectoryName(name, sequence);
        try {
          const db = orm(database);
          await db
            .table("cms_asset_directories")
            .insert({
              id,
              source_id: source.id,
              parent_id: parentId,
              name: nextName,
              parent_key: parentId ?? "",
              name_normalized: nextName.toLowerCase(),
              sort_order: input.sortOrder === undefined ? 0 : integer(input.sortOrder, "sortOrder"),
              revision: 1,
              created_at: now,
              updated_at: now,
            })
            .run();
          return mapDirectory(await requireDirectory(database, id, source.id));
        } catch (error) {
          if (!isDatabaseConstraintError(error, "unique")) throw error;
          if (!copyName) throw new CmsConflictError("Asset directory name already exists");
        }
      }
      throw new CmsConflictError("Asset directory copy name could not be allocated");
    },
    async updateDirectory(idInput: string, input: Record<string, unknown>) {
      const current = await directoryById(database, uuid(idInput, "directoryId"));
      if (!current) throw new CmsNotFoundError("Asset directory not found");
      await requireOperationalSite(database, cmsSiteOwnerId);
      const expected = integer(input.expectedRevision, "expectedRevision", 1);
      if (expected !== Number(current.revision)) throw new CmsConflictError("Asset directory revision conflict");
      const name = input.name === undefined ? current.name : directoryName(input.name);
      const parentId = input.parentId === undefined ? current.parent_id : input.parentId === null || input.parentId === "" ? null : uuid(input.parentId, "parentId");
      if (parentId === current.id) throw new CmsConflictError("Asset directory cannot be its own parent");
      if (parentId) {
        await requireDirectory(database, parentId, current.source_id);
        if (await directoryAncestor(database, parentId, current.id)) throw new CmsConflictError("Asset directory move would create a cycle");
      }
      const db = orm(database);
      const directories = (await db
        .table("cms_asset_directories")
        .select("id", "parent_id")
        .where("source_id", current.source_id)
        .getResult<{ id: string; parent_id: string | null }>()).results;
      assertDirectoryDepthRows(directories, parentId, subtreeDepth(directories, current.id));
      try {
        const db = orm(database);
        const result = await db
          .table("cms_asset_directories")
          .where("id", current.id)
          .where("revision", expected)
          .update({
            name,
            parent_id: parentId,
            parent_key: parentId ?? "",
            name_normalized: name.toLowerCase(),
            sort_order:
              input.sortOrder === undefined ? current.sort_order : integer(input.sortOrder, "sortOrder"),
            revision: increment("revision", 1),
            updated_at: new Date().toISOString(),
          })
          .run();
        if (!result.rowsWritten) throw new CmsConflictError("Asset directory revision conflict");
      } catch (error) {
        if (error instanceof CmsConflictError) throw error;
        if (isDatabaseConstraintError(error, "unique")) throw new CmsConflictError("Asset directory name already exists");
        throw error;
      }
      return mapDirectory(await requireDirectory(database, current.id, current.source_id));
    },
    async deleteDirectory(idInput: string, expectedInput: unknown) {
      const current = await directoryById(database, uuid(idInput, "directoryId"));
      if (!current) throw new CmsNotFoundError("Asset directory not found");
      await requireOperationalSite(database, cmsSiteOwnerId);
      const expected = integer(expectedInput, "expectedRevision", 1);
      const db = orm(database);
      if (
        (await db
          .table("cms_asset_directories")
          .select("id")
          .where("parent_id", current.id)
          .limit(1)
          .first()) ||
        (await db
          .table("cms_asset_directory_resources")
          .select("id")
          .where("directory_id", current.id)
          .limit(1)
          .first())
      ) {
        throw new CmsConflictError("Asset directory is not empty");
      }
      const result = await db
        .table("cms_asset_directories")
        .where("id", current.id)
        .where("revision", expected)
        .delete()
        .run();
      if (!result.rowsWritten) throw new CmsConflictError("Asset directory revision conflict");
      return { id: current.id, deleted: true as const };
    },
    async createExtension(sourceIdInput: string, input: Record<string, unknown>) {
      const source = await requireSource(database, sourceIdInput);
      await requireOperationalSite(database, source.siteId);
      const provider = assetProvider(source.providerKey);
      const assetType = assetTypeOf(input.type);
      if (provider.fixedAssetType && provider.fixedAssetType !== assetType) throw new CmsValidationError(`Asset type must be ${provider.fixedAssetType}`);
      const resourceId = normalizeResourceId(source.providerKey, extensionResourceId(input.resourceId, source.providerKey));
      if (input.directoryIds !== undefined) await assertMembershipDirectories(database, source, input.directoryIds);
      const copyFrom = input.copyTranslationFromExtensionId === undefined
        ? undefined
        : uuid(input.copyTranslationFromExtensionId, "copyTranslationFromExtensionId");
      const db = orm(database);
      const copied = copyFrom
        ? await db
          .table("cms_asset_resource_extensions")
          .select("id", "remark")
          .where("id", copyFrom)
          .first<{ id: string; remark: string | null }>()
        : undefined;
      if (copyFrom && !copied) throw new CmsValidationError("Translation copy source does not belong to the site");
      const id = crypto.randomUUID();
      const now = new Date().toISOString();
      const link = assetProviderEditsLinkCopy(provider.key);
      const title = link ? text(input.titleOverride, "title", 200) : optionalText(input.titleOverride, "title", 255);
      const alt = optionalText(input.alt, "alt", 512);
      const insert = db
        .table("cms_asset_resource_extensions")
        .insert({
          id,
          source_id: source.id,
          resource_id: resourceId,
          title,
          alt,
          remark: input.remark === undefined
            ? (link ? copied?.remark ?? null : null)
            : optionalText(input.remark, "remark", 500),
          asset_type: assetType,
          content_type: optionalText(input.contentType, "contentType", 255),
          width: optionalInteger(input.width, "width"),
          height: optionalInteger(input.height, "height"),
          duration_seconds: optionalInteger(input.durationSeconds, "durationSeconds"),
          published_at: optionalText(input.publishedAt, "publishedAt", 64),
          poster_extension_id: await posterId(database, source.siteId, input.posterExtensionId),
          status: status(input.status),
          revision: 1,
          created_at: now,
          updated_at: now,
        })
        .statement();
      const memberships = input.directoryIds === undefined ? [] : await membershipStatements(database, source, id, input.directoryIds);
      await database.batch([insert, assetTranslationSource(database, id, 1, link, link ? title : alt, copyFrom), ...memberships]);
      const created = await requireExtension(database, id);
      return presentExtension(database, mapSource(await sourceRow(database, source.id)), created, undefined, resources.publicStorageBase);
    },
    async readExtension(idInput: string) {
      const extension = await requireExtension(database, uuid(idInput, "extensionId"));
      return presentExtension(database, mapSource(await sourceRow(database, extension.source_id)), extension, undefined, resources.publicStorageBase);
    },
    async updateExtension(idInput: string, input: Record<string, unknown>) {
      const extension = await requireExtension(database, uuid(idInput, "extensionId"));
      await requireOperationalSite(database, cmsSiteOwnerId);
      const expected = integer(input.expectedRevision, "expectedRevision", 1);
      if (expected !== Number(extension.revision)) throw new CmsConflictError("CMS asset revision conflict");
      const source = mapSource(await sourceRow(database, extension.source_id));
      const memberships = input.directoryIds === undefined ? [] :
        await membershipStatements(database, source, extension.id, input.directoryIds);
      await writeExtension(database, source, extension, input, memberships);
      return presentExtension(database, source, await requireExtension(database, extension.id), undefined, resources.publicStorageBase);
    },
    async deleteExtension(idInput: string, expectedInput: unknown) {
      const extension = await requireExtension(database, uuid(idInput, "extensionId"));
      await requireOperationalSite(database, cmsSiteOwnerId);
      const expected = integer(expectedInput, "expectedRevision", 1);
      if (expected !== Number(extension.revision)) throw new CmsConflictError("CMS asset revision conflict");
      await assertAssetUnreferenced(database, cmsSiteOwnerId, extension.id);
      await removeExtension(database, extension.id, expected);
      return { id: extension.id, deleted: true as const };
    },
    async resolveEditor(_siteIdInput: string | undefined, input: Record<string, unknown>) {
      await requireSite(database, cmsSiteOwnerId);
      const assetIds = idList(input.cmsAssetIds, "cmsAssetIds");
      const storageIds = idList(input.storageIds, "storageIds");
      const db = orm(database);
      const assets = assetIds.length
        ? await db
          .table("cms_asset_resource_extensions")
          .as("e")
          .selectRaw("e.*, s.provider_key")
          .joinRaw("join cms_asset_sources s on s.id=e.source_id")
          .whereRaw(`e.id in (${assetIds.map(() => "?").join(",")})`)
          .statement(...assetIds)
          .all<ExtensionRow & { provider_key: string }>()
        : { results: [] as Array<ExtensionRow & { provider_key: string }> };
      const files = await listStorageEntriesByIds(database, storageIds);
      const entries = await storageEntriesById(
        database,
        assets.results.flatMap((row) => assetProviderUsesStorageCatalog(row.provider_key) ? [row.resource_id] : []),
      );
      const resolvedAssets = await withPosters(
        database,
        assets.results.map((row) => {
          const entry = assetProviderUsesStorageCatalog(row.provider_key) ? entries.get(row.resource_id) : undefined;
          const contentType = row.content_type || entry?.content_type || null;
          return {
            kind: "cmsAsset" as const,
            id: row.id,
            type: row.asset_type,
            name: row.title || row.resource_id,
            ...(row.alt ? { alt: row.alt } : {}),
            ...(row.remark ? { remark: row.remark } : {}),
            url: editorDeliveryUrl({
              providerKey: row.provider_key,
              resourceId: row.resource_id,
              contentType,
              visibility: entry?.visibility,
              storageKey: entry?.storage_key,
              deliveryPath: entry?.delivery_path,
              publicStorageBase: resources.publicStorageBase,
            }),
            provider: row.provider_key,
            resourceId: row.resource_id,
            ...(contentType ? { contentType } : {}),
            ...(row.poster_extension_id ? { posterExtensionId: row.poster_extension_id } : {}),
          };
        }),
      );
      return [
        ...resolvedAssets,
        ...files.filter((row) => row.entryKind === "file").map((row) => ({
          kind: "storage" as const,
          id: row.id,
          type: cmsStorageAssetType(row.assetType, row.contentType),
          name: row.logicalPath.split("/").at(-1) || row.id,
          url: row.visibility === "public" && row.deliveryPath ? publicStorageFileUrl(resources.publicStorageBase, row.storageKey, row.deliveryPath) : "",
          ...(row.contentType ? { contentType: row.contentType } : {}),
        })),
      ];
    },
  };
}

function storagePathScope(directory: string, scope: "direct" | "subtree") {
  if (!directory) {
    return scope === "direct"
      ? { sql: "instr(e.logical_path, '/')=0", values: [] as unknown[] }
      : { sql: "1=1", values: [] as unknown[] };
  }
  const prefix = `${directory}/`;
  const values: unknown[] = [prefix, storagePathUpperBound(prefix)];
  if (scope === "subtree") return { sql: "e.logical_path>=? and e.logical_path<?", values };
  values.push(storagePathRemainderIndex(prefix));
  return { sql: "e.logical_path>=? and e.logical_path<? and instr(substr(e.logical_path, ?), '/')=0", values };
}

function storageFileWhere(storageKey: string, mountKey: string, directory: string, scope: "direct" | "subtree", keyword: string) {
  const path = storagePathScope(directory, scope);
  const clauses = [
    "e.storage_key=?",
    "e.mount_key=?",
    "e.deleted_at is null",
    "e.entry_kind='file'",
    "e.asset_state='ready'",
    path.sql,
  ];
  const values: unknown[] = [storageKey, mountKey, ...path.values];
  if (keyword) {
    clauses.push("instr(lower(e.logical_path), ?)>0");
    values.push(keyword);
  }
  return { sql: clauses.join(" and "), values };
}

function wantsAssetMatch(wantedType?: string, wantedStatus?: string) {
  return Boolean(wantedType || wantedStatus);
}

function pageWindow(liveTotal: number, missingTotal: number, page: number, pageSize: number) {
  const offset = (page - 1) * pageSize;
  const liveOffset = Math.min(Math.max(offset, 0), liveTotal);
  const liveLimit = Math.max(0, Math.min(pageSize, liveTotal - liveOffset));
  const missingOffset = Math.max(0, offset - liveTotal);
  const missingLimit = Math.max(0, Math.min(pageSize - liveLimit, missingTotal - missingOffset));
  return { liveOffset, liveLimit, missingOffset, missingLimit };
}

async function extensionsByResource(database: Database, sourceId: string, resourceIds: readonly string[]) {
  const byResource = new Map<string, ExtensionRow>();
  for (let offset = 0; offset < resourceIds.length; offset += 80) {
    const chunk = resourceIds.slice(offset, offset + 80);
    const db = orm(database);
    const rows = await db
      .table("cms_asset_resource_extensions")
      .where("source_id", sourceId)
      .whereIn("resource_id", chunk)
      .orderBy("created_at")
      .orderBy("id")
      .getResult<ExtensionRow>();
    for (const row of rows.results) byResource.set(row.resource_id, row);
  }
  return byResource;
}

function matchesListedAsset(assetType: string, extensionStatus: string | undefined, wantedType?: string, wantedStatus?: string) {
  if (wantedType && assetType !== wantedType) return false;
  if (wantedStatus === "inactive") return extensionStatus === "inactive";
  if (wantedStatus === "active") return extensionStatus !== "inactive";
  return true;
}

function flag(value: unknown) {
  return value === true || value === "true";
}

function descendantDirectoryIds(directories: readonly DirectoryRow[], rootId: string) {
  const children = new Map<string, string[]>();
  for (const directory of directories) {
    if (!directory.parent_id) continue;
    children.set(directory.parent_id, [...(children.get(directory.parent_id) ?? []), directory.id]);
  }
  const result = [rootId];
  const pending = [...(children.get(rootId) ?? [])];
  const seen = new Set(result);
  while (pending.length) {
    const id = pending.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    result.push(id);
    pending.push(...(children.get(id) ?? []));
  }
  return result;
}

function copyDirectoryName(name: string, sequence: number) {
  const next = sequence === 0 ? name : sequence === 1 ? `${name} copy` : `${name} copy ${sequence}`;
  if (next.length > 255) throw new CmsConflictError("Asset directory copy name could not be allocated");
  return next;
}

async function countListedAssets(database: Database, source: ReturnType<typeof mapSource>) {
  if (!assetDirectoryDriverBrowsesStorage(source.directoryDriverKey)) {
    const db = orm(database);
    const row = await db
      .table("cms_asset_resource_extensions")
      .count("count")
      .where("source_id", source.id)
      .first<{ count: number }>();
    return Number(row?.count ?? 0);
  }
  const config = source.config as { storageKey?: string; mountKey?: string };
  const storageKey = config.storageKey ?? "default";
  const mountKey = config.mountKey ?? "public";
  const where = storageFileWhere(storageKey, mountKey, "", "subtree", "");
  const [liveTotal, missingTotal] = await Promise.all([
    countStorageFiles(database, where),
    countMissingStorageFiles(database, source.id, storageKey, mountKey, undefined, undefined),
  ]);
  return liveTotal + missingTotal;
}

async function browseStorage(
  database: Database,
  source: ReturnType<typeof mapSource>,
  input: Record<string, unknown>,
  page: number,
  pageSize: number,
  publicStorageBase?: string,
) {
  const config = source.config as { storageKey?: string; mountKey?: string };
  const storageKey = config.storageKey ?? "default";
  const mountKey = config.mountKey ?? "public";
  const directory = typeof input.directory === "string" && input.directory.trim() ? storageLogicalPath(input.directory) : "";
  const keyword = typeof input.keyword === "string" ? input.keyword.trim().toLowerCase() : "";
  const includeSubfolders = flag(input.includeSubfolders);
  const wantedType = input.type ? assetTypeOf(input.type) : undefined;
  const wantedStatus = input.status ? status(input.status) : undefined;
  const scope = includeSubfolders ? "subtree" : "direct";
  const where = storageFileWhere(storageKey, mountKey, directory, scope, keyword);
  const filtering = wantsAssetMatch(wantedType, wantedStatus);
  const [listing, missingTotal, directories] = await Promise.all([
    filtering
      ? filterStorageFiles(database, source.id, where, wantedType, wantedStatus)
      : countStorageFiles(database, where),
    !directory && !keyword ? countMissingStorageFiles(database, source.id, storageKey, mountKey, wantedType, wantedStatus) : 0,
    keyword ? [] : listStorageDirectories(database, storageKey, mountKey, directory),
  ]);
  const filtered = typeof listing === "number" ? undefined : listing;
  const liveTotal = typeof listing === "number" ? listing : listing.files.length;
  const window = pageWindow(liveTotal, missingTotal, page, pageSize);
  const [files, missing] = await Promise.all([
    filtered
      ? filtered.files.slice(window.liveOffset, window.liveOffset + window.liveLimit)
      : window.liveLimit
        ? listStorageFiles(database, where, window.liveLimit, window.liveOffset)
        : [],
    window.missingLimit
      ? listMissingStorageFiles(database, source.id, storageKey, mountKey, wantedType, wantedStatus, window.missingLimit, window.missingOffset)
      : [],
  ]);
  const byResource = filtered?.extensions ?? await extensionsByResource(database, source.id, files.map((file) => file.id));
  return {
    source,
    directoryDriver: assetDirectoryDriverDefinition("storage-directory"),
    directory,
    breadcrumbs: breadcrumbsFromPath(directory),
    directories,
    allDirectories: [],
    items: await withPosters(database, [
      ...files.map((file) => storageResource(source, {
        id: file.id,
        logicalPath: file.logical_path,
        deliveryPath: file.delivery_path,
        visibility: file.visibility,
        assetType: file.asset_type,
        contentType: file.content_type,
        storageKey: file.storage_key,
        updatedAt: file.updated_at,
      }, byResource.get(file.id), publicStorageBase)),
      ...missing.map((row) => extensionResource(source, row, [], undefined, publicStorageBase)),
    ]),
    page,
    pageSize,
    total: liveTotal + missingTotal,
  };
}

async function listStorageDirectories(database: Database, storageKey: string, mountKey: string, directory: string) {
  const filters = ["storage_key=?", "mount_key=?", "deleted_at is null"];
  const values: unknown[] = [directory ? storagePathRemainderIndex(`${directory}/`) : 1, storageKey, mountKey];
  if (directory) {
    const prefix = `${directory}/`;
    filters.push("logical_path>=?", "logical_path<?");
    values.push(prefix, storagePathUpperBound(prefix));
  }
  const db = orm(database);
  const rows = await db
    .table(
      fromExpression(`(
           select
             case when instr(rel, '/')=0 then rel else substr(rel, 1, instr(rel, '/')-1) end as name,
             updated_at,
             case when entry_kind='file' and asset_state='ready' and instr(rel, '/')>0 and instr(substr(rel, instr(rel, '/')+1), '/')=0 then 1 else 0 end as entry_count,
             case when entry_kind='directory' or instr(rel, '/')>0 then 1 else 0 end as folder_row
           from (
             select substr(logical_path, ?) as rel, entry_kind, asset_state, updated_at
             from storage_entries
             where ${filters.join(" and ")}
           ) as scoped
         ) as named`),
    )
    .selectRaw("name, max(updated_at) as updated_at, sum(entry_count) as entry_count")
    .whereRaw("folder_row=1")
    .groupByRaw("name")
    .statement(...values)
    .all<{ name: string; updated_at: string; entry_count: number | null }>();
  return rows.results
    .flatMap((row) => row.name ? [{
      path: directory ? `${directory}/${row.name}` : row.name,
      name: row.name,
      entryCount: Number(row.entry_count ?? 0),
      updatedAt: row.updated_at,
    }] : [])
    .sort((left, right) => left.name.localeCompare(right.name));
}

async function countStorageFiles(database: Database, where: { sql: string; values: unknown[] }) {
  const db = orm(database);
  const row = await db
    .table("storage_entries")
    .as("e")
    .selectRaw("count(*) as count")
    .whereRaw(where.sql)
    .statement(...where.values)
    .first<{ count: number }>();
  return Number(row?.count ?? 0);
}

async function listStorageFiles(database: Database, where: { sql: string; values: unknown[] }, limit: number, offset: number) {
  const db = orm(database);
  const rows = await db
    .table("storage_entries")
    .as("e")
    .selectRaw(
      "e.id, e.logical_path, e.delivery_path, e.visibility, e.asset_type, e.storage_key, e.updated_at, o.content_type",
    )
    .joinRaw(
      "left join storage_objects o on o.storage_key=e.storage_key and o.object_key=e.object_key and o.deleted_at is null",
    )
    .whereRaw(where.sql)
    .orderByRaw("e.logical_path collate binary")
    .limitRaw("?")
    .offsetRaw("?")
    .statement(...where.values, limit, offset)
    .all<LevelFileRow>();
  return rows.results;
}

async function filterStorageFiles(
  database: Database,
  sourceId: string,
  where: { sql: string; values: unknown[] },
  wantedType: string | undefined,
  wantedStatus: string | undefined,
) {
  const db = orm(database);
  const [listed, extensions] = await Promise.all([
    db
      .table("storage_entries")
      .as("e")
      .selectRaw(
        "e.id, e.logical_path, e.delivery_path, e.visibility, e.asset_type, e.storage_key, e.updated_at, o.content_type",
      )
      .joinRaw(
        "left join storage_objects o on o.storage_key=e.storage_key and o.object_key=e.object_key and o.deleted_at is null",
      )
      .whereRaw(where.sql)
      .orderByRaw("e.logical_path collate binary")
      .statement(...where.values)
      .all<LevelFileRow>(),
    extensionsForStorageFiles(database, sourceId, where),
  ]);
  return {
    extensions,
    files: listed.results.filter((file) => {
      const extension = extensions.get(file.id);
      const assetType = extension?.asset_type ?? cmsStorageAssetType(file.asset_type, file.content_type);
      return matchesListedAsset(assetType, extension?.status, wantedType, wantedStatus);
    }),
  };
}

async function extensionsForStorageFiles(database: Database, sourceId: string, where: { sql: string; values: unknown[] }) {
  const db = orm(database);
  const rows = await db
    .table("cms_asset_resource_extensions")
    .as("x")
    .selectRaw("x.*")
    .joinRaw("inner join storage_entries e on e.id=x.resource_id")
    .whereRaw(`x.source_id=? and ${where.sql}`)
    .orderByRaw("x.created_at, x.id")
    .statement(sourceId, ...where.values)
    .all<ExtensionRow>();
  const byResource = new Map<string, ExtensionRow>();
  for (const row of rows.results) byResource.set(row.resource_id, row);
  return byResource;
}

function missingStorageSql(wantedType?: string, wantedStatus?: string) {
  const clauses = [
    "x.source_id=?",
    `not exists (
      select 1 from storage_entries e
      where e.id=x.resource_id and e.storage_key=? and e.mount_key=?
        and e.deleted_at is null and e.entry_kind='file' and e.asset_state='ready'
    )`,
  ];
  const values: unknown[] = [];
  if (wantedType) {
    clauses.push("x.asset_type=?");
    values.push(wantedType);
  }
  if (wantedStatus === "inactive") clauses.push("x.status='inactive'");
  else if (wantedStatus === "active") clauses.push("x.status!='inactive'");
  return { sql: clauses.join(" and "), values };
}

async function countMissingStorageFiles(
  database: Database,
  sourceId: string,
  storageKey: string,
  mountKey: string,
  wantedType: string | undefined,
  wantedStatus: string | undefined,
) {
  const missing = missingStorageSql(wantedType, wantedStatus);
  const db = orm(database);
  const row = await db
    .table("cms_asset_resource_extensions")
    .as("x")
    .selectRaw("count(*) as count")
    .whereRaw(missing.sql)
    .statement(sourceId, storageKey, mountKey, ...missing.values)
    .first<{ count: number }>();
  return Number(row?.count ?? 0);
}

async function listMissingStorageFiles(
  database: Database,
  sourceId: string,
  storageKey: string,
  mountKey: string,
  wantedType: string | undefined,
  wantedStatus: string | undefined,
  limit: number,
  offset: number,
) {
  const missing = missingStorageSql(wantedType, wantedStatus);
  const db = orm(database);
  const rows = await db
    .table("cms_asset_resource_extensions")
    .as("x")
    .selectRaw("*")
    .whereRaw(missing.sql)
    .orderByRaw("x.created_at, x.id")
    .limitRaw("?")
    .offsetRaw("?")
    .statement(sourceId, storageKey, mountKey, ...missing.values, limit, offset)
    .all<ExtensionRow>();
  return rows.results;
}

type LevelFileRow = Readonly<{
  id: string;
  logical_path: string;
  delivery_path: string | null;
  visibility: string | null;
  asset_type: string | null;
  storage_key: string;
  updated_at: string;
  content_type: string | null;
}>;

async function browseVirtual(database: Database, source: ReturnType<typeof mapSource>, input: Record<string, unknown>, page: number, pageSize: number, publicStorageBase?: string) {
  const db = orm(database);
  const directories = (
    await db
      .table("cms_asset_directories")
      .where("source_id", source.id)
      .orderBy("sort_order")
      .orderBy("name")
      .getResult<DirectoryRow>()
  ).results;
  const directoryId = input.directoryId ? uuid(input.directoryId, "directoryId") : null;
  if (directoryId && !directories.some((item) => item.id === directoryId)) throw new CmsNotFoundError("Asset directory not found");
  const includeSubfolders = flag(input.includeSubfolders);
  const keyword = typeof input.keyword === "string" ? input.keyword.trim().toLowerCase() : "";
  const scope = directoryId ? new Set(includeSubfolders ? descendantDirectoryIds(directories, directoryId) : [directoryId]) : null;
  const visibleDirectories = keyword
    ? directories.filter((item) => item.name.toLowerCase().includes(keyword) && (!scope || scope.has(item.id)))
    : directories.filter((item) => (item.parent_id ?? null) === directoryId);
  const extensions = (await db
    .table("cms_asset_resource_extensions")
    .where("source_id", source.id)
    .orderBy("created_at")
    .orderBy("id")
    .getResult<ExtensionRow>()).results;
  const memberships = (await db
    .table("cms_asset_directory_resources")
    .select("directory_id", "extension_id")
    .where("source_id", source.id)
    .getResult<{ directory_id: string; extension_id: string }>()).results;
  const directoriesByExtension = new Map<string, string[]>();
  for (const membership of memberships) {
    directoriesByExtension.set(membership.extension_id, [...(directoriesByExtension.get(membership.extension_id) ?? []), membership.directory_id]);
  }
  const wantedType = input.type ? assetTypeOf(input.type) : undefined;
  const wantedStatus = input.status ? status(input.status) : undefined;
  const matched = extensions.filter((item) => {
    const folders = directoriesByExtension.get(item.id) ?? [];
    if (scope && !folders.some((folder) => scope.has(folder))) return false;
    if (!scope && !includeSubfolders && folders.length) return false;
    if (keyword && ![item.title, item.resource_id, item.alt].some((value) => value?.toLowerCase().includes(keyword))) return false;
    if (wantedType && item.asset_type !== wantedType) return false;
    if (wantedStatus && item.status !== wantedStatus) return false;
    return true;
  });
  return {
    source,
    directoryDriver: assetDirectoryDriverDefinition("asset-virtual"),
    directoryId,
    breadcrumbs: virtualBreadcrumbs(directories, directoryId),
    directories: visibleDirectories.map(mapDirectory),
    allDirectories: directories.map(mapDirectory),
    items: await withPosters(
      database,
      matched.slice((page - 1) * pageSize, page * pageSize).map((item) => extensionResource(source, item, directoriesByExtension.get(item.id) ?? [], undefined, publicStorageBase)),
    ),
    page,
    pageSize,
    total: matched.length,
  };
}

function storageResource(source: ReturnType<typeof mapSource>, file: { id: string; logicalPath: string; deliveryPath: string | null; visibility: string | null; assetType: string | null; contentType: string | null; storageKey: string; updatedAt: string }, extension?: ExtensionRow, publicStorageBase?: string) {
  const assetType = extension?.asset_type ?? cmsStorageAssetType(file.assetType, file.contentType);
  const title = extension?.title || file.logicalPath.split("/").at(-1) || file.id;
  const registered = Boolean(extension);
  return {
    assetId: extension?.id ?? null,
    ...(extension ? { extensionId: extension.id, revision: Number(extension.revision), extensionStatus: extension.status, createdAt: extension.created_at, updatedAt: extension.updated_at } : {}),
    sourceId: source.id,
    sourceKey: source.key,
    sourceLabel: source.label,
    providerKey: source.providerKey,
    resourceId: file.id,
    logicalPath: file.logicalPath,
    deliveryPath: file.deliveryPath,
    visibility: file.visibility,
    storageUpdatedAt: file.updatedAt,
    assetType,
    title,
    ...(extension?.title ? { titleOverride: extension.title } : {}),
    ...(extension?.alt ? { alt: extension.alt } : {}),
    ...(file.contentType ? { contentType: file.contentType } : {}),
    ...(extension?.width ? { width: Number(extension.width) } : {}),
    ...(extension?.height ? { height: Number(extension.height) } : {}),
    ...(extension?.duration_seconds ? { durationSeconds: Number(extension.duration_seconds) } : {}),
    ...(extension?.published_at ? { publishedAt: extension.published_at } : {}),
    ...(extension?.poster_extension_id ? { posterExtensionId: extension.poster_extension_id } : {}),
    delivery: file.visibility === "public" && file.deliveryPath ? { type: "file" as const, url: storagePublicUrl(file.storageKey, file.deliveryPath), ...(file.contentType ? { contentType: file.contentType } : {}) } : undefined,
    ...(file.visibility === "public" && file.deliveryPath ? { publishedUrl: publishedStorageAddress(publicStorageBase, file.deliveryPath) } : {}),
    resolution: "resolved" as const,
    directoryIds: [],
    capabilities: assetResourceCapabilities(source.capabilities, { registered, deliverable: Boolean(file.deliveryPath), external: false }),
  };
}

function extensionResource(source: ReturnType<typeof mapSource>, row: ExtensionRow, directoryIds: readonly string[], entry?: StorageEntry | null, publicStorageBase?: string) {
  const delivery = assetProviderUsesStorageCatalog(source.providerKey)
    ? entry?.visibility === "public" && entry.delivery_path
      ? { type: "file" as const, url: storagePublicUrl(entry.storage_key, entry.delivery_path), ...(row.content_type ? { contentType: row.content_type } : {}) }
      : undefined
    : deliveryFor(source.providerKey, row.resource_id, row.content_type);
  return {
    assetId: row.id,
    extensionId: row.id,
    sourceId: source.id,
    sourceKey: source.key,
    sourceLabel: source.label,
    providerKey: source.providerKey,
    resourceId: row.resource_id,
    ...(entry ? { logicalPath: entry.logical_path, deliveryPath: entry.delivery_path, visibility: entry.visibility, storageUpdatedAt: entry.updated_at } : {}),
    assetType: row.asset_type,
    title: row.title || row.resource_id,
    ...(row.title ? { titleOverride: row.title } : {}),
    ...(row.alt ? { alt: row.alt } : {}),
    ...(row.remark ? { remark: row.remark } : {}),
    ...(row.content_type ? { contentType: row.content_type } : {}),
    ...(row.width ? { width: Number(row.width) } : {}),
    ...(row.height ? { height: Number(row.height) } : {}),
    ...(row.duration_seconds ? { durationSeconds: Number(row.duration_seconds) } : {}),
    ...(row.published_at ? { publishedAt: row.published_at } : {}),
    ...(row.poster_extension_id ? { posterExtensionId: row.poster_extension_id } : {}),
    ...(delivery ? { delivery } : {}),
    ...(assetProviderUsesStorageCatalog(source.providerKey) && entry?.visibility === "public" && entry.delivery_path
      ? { publishedUrl: publishedStorageAddress(publicStorageBase, entry.delivery_path) }
      : {}),
    resolution: assetProviderUsesStorageCatalog(source.providerKey) ? entry ? "resolved" as const : "missing" as const : "unverified" as const,
    extensionStatus: row.status,
    revision: Number(row.revision),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    directoryIds,
    capabilities: assetResourceCapabilities(source.capabilities, {
      registered: true,
      deliverable: Boolean(delivery),
      external: assetResourceDriverAddress(source.resourceDriverKey) !== "storage",
    }),
  };
}

async function presentExtension(database: Database, source: ReturnType<typeof mapSource>, row: ExtensionRow, entry?: StorageEntry | null, publicStorageBase?: string) {
  const db = orm(database);
  const folders = await db
    .table("cms_asset_directory_resources")
    .select("directory_id")
    .where("extension_id", row.id)
    .getResult<{ directory_id: string }>();
  const storage = entry === undefined && assetProviderUsesStorageCatalog(source.providerKey) ? await storageEntry(database, row.resource_id) : entry;
  const [presented] = await withPosters(database, [extensionResource(source, row, folders.results.map((item) => item.directory_id), storage, publicStorageBase)]);
  return presented!;
}

async function withPosters<T extends { posterExtensionId?: string }>(database: Database, items: readonly T[]): Promise<(T & { poster?: { url: string } })[]> {
  const posters = await posterUrls(database, items.flatMap((item) => item.posterExtensionId ? [item.posterExtensionId] : []));
  if (!posters.size) return [...items];
  return items.map((item) => {
    const poster = item.posterExtensionId ? posters.get(item.posterExtensionId) : undefined;
    return poster ? { ...item, poster } : item;
  });
}

async function posterUrls(database: Database, ids: readonly string[]) {
  const unique = [...new Set(ids)];
  const map = new Map<string, { url: string }>();
  if (!unique.length) return map;
  const rows: Array<{ id: string; resource_id: string; content_type: string | null; asset_type: string; provider_key: string }> = [];
  for (let offset = 0; offset < unique.length; offset += 80) {
    const chunk = unique.slice(offset, offset + 80);
    const db = orm(database);
    const listed = await db
      .table("cms_asset_resource_extensions")
      .as("e")
      .selectRaw("e.id, e.resource_id, e.content_type, e.asset_type, s.provider_key")
      .joinRaw("join cms_asset_sources s on s.id=e.source_id")
      .whereRaw(`e.id in (${chunk.map(() => "?").join(",")})`)
      .statement(...chunk)
      .all<{
        id: string;
        resource_id: string;
        content_type: string | null;
        asset_type: string;
        provider_key: string;
      }>();
    rows.push(...listed.results);
  }
  const storageIds = rows.filter((row) => assetProviderUsesStorageCatalog(row.provider_key) && cmsStoredAssetRole(row.asset_type, "poster")).map((row) => row.resource_id);
  const entries = await storageEntriesById(database, storageIds);
  for (const row of rows) {
    if (!cmsStoredAssetRole(row.asset_type, "poster")) continue;
    const url = assetProviderUsesStorageCatalog(row.provider_key)
      ? storagePosterUrl(entries.get(row.resource_id))
      : fileDeliveryUrl(deliveryFor(row.provider_key, row.resource_id, row.content_type));
    if (url) map.set(row.id, { url });
  }
  return map;
}

function storagePosterUrl(entry: StorageEntry | undefined) {
  if (!entry || entry.visibility !== "public" || !entry.delivery_path) return undefined;
  return storagePublicUrl(entry.storage_key, entry.delivery_path);
}

function fileDeliveryUrl(delivery: ReturnType<typeof deliveryFor>) {
  return delivery?.type === "file" ? delivery.url : undefined;
}

async function writeExtension(database: Database, source: { providerKey: string }, current: ExtensionRow, input: Record<string, unknown>, memberships: readonly DatabaseStatement[] = []) {
  const assetType = input.type === undefined ? current.asset_type : assetTypeOf(input.type);
  const provider = assetProvider(source.providerKey);
  if (provider.fixedAssetType && provider.fixedAssetType !== assetType) throw new CmsValidationError(`Asset type must be ${provider.fixedAssetType}`);
  const resourceId = input.resourceId === undefined ? current.resource_id : normalizeResourceId(source.providerKey, extensionResourceId(input.resourceId, source.providerKey));
  const title = assetProviderEditsLinkCopy(source.providerKey)
    ? (input.titleOverride === undefined ? current.title : text(input.titleOverride, "title", 200))
    : (input.titleOverride === undefined ? current.title : optionalText(input.titleOverride, "title", 255));
  const remark = assetProviderEditsLinkCopy(source.providerKey)
    ? (input.remark === undefined ? current.remark : optionalText(input.remark, "remark", 500))
    : current.remark;
  const alt = input.alt === undefined ? current.alt : optionalText(input.alt, "alt", 512);
  const link = assetProviderEditsLinkCopy(source.providerKey);
  const translation = (link ? title !== current.title : alt !== current.alt)
    ? [assetTranslationSource(database, current.id, Number(current.revision) + 1, link, link ? title : alt)]
    : [];
  const db = orm(database);
  const update = db
    .table("cms_asset_resource_extensions")
    .where("id", current.id)
    .where("revision", current.revision)
    .update({
      resource_id: resourceId,
      title,
      alt,
      remark,
      asset_type: assetType,
      content_type:
        input.contentType === undefined
          ? current.content_type
          : optionalText(input.contentType, "contentType", 255),
      width: input.width === undefined ? current.width : optionalInteger(input.width, "width"),
      height: input.height === undefined ? current.height : optionalInteger(input.height, "height"),
      duration_seconds:
        input.durationSeconds === undefined
          ? current.duration_seconds
          : optionalInteger(input.durationSeconds, "durationSeconds"),
      published_at:
        input.publishedAt === undefined
          ? current.published_at
          : optionalText(input.publishedAt, "publishedAt", 64),
      poster_extension_id:
        input.posterExtensionId === undefined
          ? current.poster_extension_id
          : await posterId(database, cmsSiteOwnerId, input.posterExtensionId),
      status: await nextAssetStatus(database, current, input.status),
      revision: increment("revision", 1),
      updated_at: new Date().toISOString(),
    })
    .statement();
  if (memberships.length) {
    const guard = db.table().selectRaw("json_extract(case when changes() > 0 then 'null' else 'Asset revision conflict' end, '$') as valid").statement();
    try {
      if (translation.length) await database.batch([update, ...translation, guard, ...memberships]);
      else await database.batch([update, guard, ...memberships]);
    } catch (error) {
      const latest = await requireExtension(database, current.id);
      if (Number(latest.revision) !== Number(current.revision)) throw new CmsConflictError("CMS asset revision conflict");
      throw error;
    }
    return;
  }
  const [result] = await database.batch([update, ...translation]);
  if (!result?.rowsWritten) throw new CmsConflictError("CMS asset revision conflict");
}

async function assertMembershipDirectories(database: Database, source: ReturnType<typeof mapSource>, value: unknown) {
  if (!Array.isArray(value)) throw new CmsValidationError("Invalid directoryIds");
  const ids = [...new Set(value.map((item) => uuid(item, "directoryId")))];
  if (!ids.length) return ids;
  const db = orm(database);
  const rows = await db
    .table("cms_asset_directories")
    .select("id")
    .where("source_id", source.id)
    .whereIn("id", ids)
    .getResult<{ id: string }>();
  if (rows.results.length !== ids.length) throw new CmsConflictError("Asset directory must belong to the source");
  return ids;
}

async function membershipStatements(database: Database, source: ReturnType<typeof mapSource>, extensionId: string, value: unknown) {
  const ids = await assertMembershipDirectories(database, source, value);
  const now = new Date().toISOString();
  const db = orm(database);
  return [
    db
      .table("cms_asset_directory_resources")
      .where("extension_id", extensionId)
      .delete()
      .statement(),
    ...ids.map((directoryId, index) => orm(database)
      .table("cms_asset_directory_resources")
      .insert({
        id: crypto.randomUUID(),
        source_id: source.id,
        directory_id: directoryId,
        extension_id: extensionId,
        sort_order: index,
        created_at: now,
        updated_at: now,
      })
      .statement()),
  ];
}

async function nextAssetStatus(database: Database, current: ExtensionRow, value: unknown) {
  const next = value === undefined ? current.status : status(value);
  if (current.status === "active" && next === "inactive") await assertReferencedBySiteFile(database, cmsSiteOwnerId, current.id);
  return next;
}

async function assertAssetUnreferenced(database: Database, siteId: string, id: string) {
  const referenceTypes = cmsStoredAssetTypes;
  if (
    await hasFixedResourceReference(database, referenceTypes, id)
  ) {
    throw new CmsConflictError("CMS asset is referenced");
  }
  await assertReferencedBySiteFile(database, siteId, id);
}




async function assertReferencedBySiteFile(database: Database, siteId: string, id: string) {
  const db = orm(database);
  const rows = await db
    .table("cms_files")
    .selectRaw("content_json")
    .whereRaw("content_json like ?", `%${id}%`)
    .getResult<{ content_json: string }>();
  if (rows.results.some((row) => siteFileContentReferencesAsset(row.content_json, id))) {
    throw new CmsConflictError("CMS asset is referenced");
  }
}

async function removeExtension(database: Database, id: string, revision: number) {
  const db = orm(database);
  const asset = db.table("cms_asset_resource_extensions");
  const lock = asset.where("id", id).where("revision", revision).updateRaw("revision=revision").statement();
  const check = db.table().selectRaw("json_extract(case when changes()>0 then 'null' else 'Asset revision conflict' end, '$') as valid").statement();
  try {
    await database.batch([
      lock,
      check,
      prepareCmsTranslationRetirement(database, `cms.storage.${id}`, revision),
      prepareCmsTranslationRetirement(database, `cms.link.${id}`, revision),
      asset.where("poster_extension_id", id).update({ poster_extension_id: null }).statement(),
      db.table("cms_asset_directory_resources").where("extension_id", id).delete().statement(),
      asset.where("id", id).where("revision", revision).delete().statement(),
    ]);
  } catch (error) {
    const current = await asset.where("id", id).select("revision").first<{ revision: number }>();
    if (!current || Number(current.revision) !== revision) throw new CmsConflictError("CMS asset revision conflict");
    throw error;
  }
}

async function ensureSources(database: Database, siteId: string) {
  const db = orm(database);
  const existing = await db
    .table("cms_asset_sources")
    .select("key", "label")
    .getResult<{ key: string; label: string }>();
  const labels = new Map(existing.results.map((row) => [row.key, row.label]));
  const now = new Date().toISOString();
  for (const source of siteAssetSources(siteId)) {
    const label = labels.get(source.key);
    if (label === undefined) {
      const db = orm(database);
      await db
        .table("cms_asset_sources")
        .insert({
          id: crypto.randomUUID(),
          key: source.key,
          label: source.label,
          provider_key: source.providerKey,
          resource_driver_key: source.resourceDriverKey,
          directory_driver_key: source.directoryDriverKey,
          connection_key: null,
          config_json: JSON.stringify(source.config),
          sort_order: source.sortOrder,
          status: "active",
          revision: 1,
          created_at: now,
          updated_at: now,
        })
        .run();
      continue;
    }
    if (label === source.label) continue;
    const db = orm(database);
    await db
      .table("cms_asset_sources")
      .where("key", source.key)
      .update({ label: source.label, updated_at: now })
      .run();
  }
}

async function storageEntry(database: Database, id: string) {
  const entry = await readStorageEntry(database, id);
  return entry ? toStorageEntry(entry) : null;
}

async function requireSource(database: Database, idInput: string) {
  return mapSource(await sourceRow(database, uuid(idInput, "sourceId")));
}

async function sourceRow(database: Database, id: string) {
  const db = orm(database);
  const row = await db.table("cms_asset_sources").where("id", id).first<SourceRow>();
  if (!row) throw new CmsNotFoundError("CMS asset source not found");
  return row;
}

async function requireExtension(database: Database, idInput: string) {
  const db = orm(database);
  const row = await db
    .table("cms_asset_resource_extensions")
    .where("id", uuid(idInput, "extensionId"))
    .first<ExtensionRow>();
  if (!row) throw new CmsNotFoundError("CMS asset extension not found");
  return row;
}

type DirectoryRow = Readonly<{
  id: string;
  source_id: string;
  parent_id: string | null;
  name: string;
  sort_order: number;
  revision: number;
  created_at: string;
  updated_at: string;
}>;

async function directoryById(database: Database, id: string) {
  const db = orm(database);
  return db.table("cms_asset_directories").where("id", id).first<DirectoryRow>();
}

async function requireDirectory(database: Database, id: string, sourceId: string) {
  const row = await directoryById(database, id);
  if (!row || row.source_id !== sourceId) throw new CmsNotFoundError("Asset directory not found");
  return row;
}

async function directoryAncestor(database: Database, startId: string, targetId: string) {
  let cursor: string | null = startId;
  const seen = new Set<string>();
  while (cursor && !seen.has(cursor)) {
    if (cursor === targetId) return true;
    seen.add(cursor);
    const row = await directoryById(database, cursor);
    cursor = row?.parent_id ?? null;
  }
  return false;
}

async function posterId(database: Database, siteId: string, value: unknown) {
  if (value === undefined || value === null || value === "") return null;
  const id = uuid(value, "posterExtensionId");
  const db = orm(database);
  const row = await db
    .table("cms_asset_resource_extensions")
    .select("asset_type")
    .where("id", id)
    .where("status", "active")
    .first<{ asset_type: string }>();
  if (!row || !cmsStoredAssetRole(row.asset_type, "poster")) throw new CmsConflictError(`Poster must be an active ${cmsPosterAssetType} asset`);
  return id;
}

async function requireSite(database: Database, siteId: string) {
  await requireOperationalSite(database, siteId);
  return cmsSiteOwnerId;
}

function mapSource(row: SourceRow) {
  const provider = assetProvider(row.provider_key);
  return {
    id: row.id,
    siteId: cmsSiteOwnerId,
    key: row.key,
    label: row.label,
    providerKey: row.provider_key,
    resourceDriverKey: row.resource_driver_key,
    directoryDriverKey: row.directory_driver_key,
    connectionKey: row.connection_key,
    config: JSON.parse(row.config_json) as unknown,
    capabilities: provider.sourceCapabilities,
    sortOrder: Number(row.sort_order),
    status: row.status,
    revision: Number(row.revision),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapDirectory(row: DirectoryRow) {
  return {
    id: row.id,
    siteId: cmsSiteOwnerId,
    sourceId: row.source_id,
    parentId: row.parent_id,
    name: row.name,
    sortOrder: Number(row.sort_order),
    revision: Number(row.revision),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function breadcrumbsFromPath(directory: string) {
  const parts = directory.split("/").filter(Boolean);
  return [{ name: "/", path: "" }, ...parts.map((name, index) => ({ name, path: parts.slice(0, index + 1).join("/") }))];
}

function virtualBreadcrumbs(directories: readonly DirectoryRow[], directoryId: string | null) {
  const crumbs: Array<{ id?: string; name: string }> = [{ name: "/" }];
  const chain: DirectoryRow[] = [];
  let cursor = directoryId;
  const byId = new Map(directories.map((item) => [item.id, item]));
  const seen = new Set<string>();
  while (cursor && !seen.has(cursor)) {
    const item = byId.get(cursor);
    if (!item) break;
    seen.add(cursor);
    chain.unshift(item);
    cursor = item.parent_id;
  }
  return [...crumbs, ...chain.map((item) => ({ id: item.id, name: item.name }))];
}

function assetTypeOf(value: unknown): AssetType {
  if (typeof value !== "string" || !isCmsStoredAssetType(value)) throw new CmsValidationError("Invalid asset type");
  return value;
}

export async function assertNavigableLinkTargets(database: Database, targets: readonly { reference: string; id: string }[]) {
  const unique = [...new Map(targets.map((target) => [`${target.reference}\0${target.id}`, target])).values()];
  if (!unique.length) return;
  const ids = [...new Set(unique.map((target) => target.id))];
  const db = orm(database);
  const rows = await db
    .table("cms_asset_resource_extensions")
    .as("e")
    .selectRaw(
      "e.id, e.asset_type, e.status, e.resource_id, s.provider_key, s.status as source_status",
    )
    .joinRaw("join cms_asset_sources s on s.id=e.source_id")
    .whereRaw(`e.id in (${ids.map(() => "?").join(",")})`)
    .statement(...ids)
    .all<{
      id: string;
      asset_type: string;
      status: string;
      resource_id: string;
      provider_key: string;
      source_status: string;
    }>();
  const found = new Map(rows.results.map((row) => [row.id, row]));
  const storageIds = rows.results.filter((row) => assetProviderUsesStorageCatalog(row.provider_key)).map((row) => row.resource_id);
  const entries = await storageEntriesById(database, storageIds);
  for (const target of unique) {
    const parsed = parseCmsReference(target.reference);
    const row = found.get(target.id);
    if (!parsed || parsed.kind !== "asset" || !row || row.status !== "active" || row.source_status !== "active" || row.asset_type !== parsed.assetType) {
      throw new CmsConflictError("Link must point at an active asset");
    }
    if (!isNavigableLinkProvider(row.provider_key)) throw new CmsConflictError("Link must point at an addressable asset");
    if (assetProviderUsesStorageCatalog(row.provider_key)) {
      const entry = entries.get(row.resource_id);
      if (!entry || entry.visibility !== "public" || !entry.delivery_path) throw new CmsConflictError("Link must point at an addressable asset");
    }
  }
}

export async function readNavigableAssetHref(database: Database, reference: string, id: string, publicStorageBase?: string) {
  try {
    await assertNavigableLinkTargets(database, [{ reference, id }]);
  } catch {
    return undefined;
  }
  const db = orm(database);
  const row = await db
    .table("cms_asset_resource_extensions")
    .as("e")
    .project(expr.col("e.resource_id"), expr.col("s.provider_key"))
    .join("cms_asset_sources", "s", expr.eq(expr.col("s.id"), expr.col("e.source_id")))
    .where(expr.eq(expr.col("e.id"), id))
    .first<{ resource_id: string; provider_key: string }>();
  if (!row) return undefined;
  if (!assetProviderUsesStorageCatalog(row.provider_key)) return deliveryFor(row.provider_key, row.resource_id)?.url;
  const entry = (await storageEntriesById(database, [row.resource_id])).get(row.resource_id);
  if (!entry?.delivery_path || entry.visibility !== "public") return undefined;
  return publicStorageFileUrl(publicStorageBase, entry.storage_key, entry.delivery_path);
}

export type PublishedImageFile =
  | Readonly<{ body: BodyInit; contentType: string; etag?: string }>
  | Readonly<{ location: string }>;

export async function readPublishedImageFile(database: Database, storage: Storage, assetId: string): Promise<PublishedImageFile | undefined> {
  const db = orm(database);
  const row = await db
    .table("cms_asset_resource_extensions")
    .as("e")
    .project(
      expr.col("e.asset_type"),
      expr.col("e.status"),
      expr.col("e.content_type"),
      expr.col("e.resource_id"),
      expr.col("s.provider_key"),
      { expression: expr.col("s.status"), as: "source_status" },
    )
    .join("cms_asset_sources", "s", expr.eq(expr.col("s.id"), expr.col("e.source_id")))
    .where(expr.eq(expr.col("e.id"), assetId))
    .first<{
      asset_type: string;
      status: string;
      content_type: string | null;
      resource_id: string;
      provider_key: string;
      source_status: string;
    }>();
  if (!row || row.status !== "active" || row.source_status !== "active" || row.asset_type !== "image") return undefined;
  const contentType = row.content_type?.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  if (contentType && !contentType.startsWith("image/")) return undefined;
  if (!assetProviderUsesStorageCatalog(row.provider_key)) {
    const location = publishedImageLocation(fileDeliveryUrl(deliveryFor(row.provider_key, row.resource_id, row.content_type)));
    return location ? { location } : undefined;
  }
  const entry = await findPublicMountedStorageEntry(database, { id: row.resource_id, mountKey: siteStorageMountKey() });
  if (!entry?.deliveryPath || entry.entryKind !== "file") return undefined;
  const loaded = await createStorageCatalog(database, storage).readPublic(entry.deliveryPath, entry.storageKey);
  if (!loaded) return undefined;
  const storedType = (contentType || loaded.contentType).split(";", 1)[0]?.trim().toLowerCase() ?? "";
  return { body: loaded.body, contentType: storedType, etag: loaded.etag };
}

function publishedImageLocation(value: string | undefined) {
  if (!value || /[\r\n\\]/.test(value)) return undefined;
  if (value.startsWith("/") && !value.startsWith("//")) return value;
  try {
    const url = new URL(value);
    if (url.protocol === "https:" && !url.username && !url.password) return url.href;
  } catch {
    return undefined;
  }
  return undefined;
}

async function storageEntriesById(database: Database, ids: readonly string[]) {
  const map = new Map<string, StorageEntry>();
  for (const entry of await listStorageEntriesByIds(database, ids)) map.set(entry.id, toStorageEntry(entry));
  return map;
}

function toStorageEntry(entry: StorageCatalogEntry): StorageEntry {
  return {
    id: entry.id,
    storage_key: entry.storageKey,
    entry_kind: entry.entryKind,
    object_key: entry.objectKey,
    mount_key: entry.mountKey,
    logical_path: entry.logicalPath,
    delivery_path: entry.deliveryPath,
    visibility: entry.visibility,
    asset_type: entry.assetType,
    content_type: entry.contentType,
    updated_at: entry.updatedAt,
  };
}

function idList(value: unknown, field: string) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 100) throw new CmsValidationError(`Invalid ${field}`);
  return [...new Set(value.map((item) => uuid(item, field)))];
}

function pageNumber(value: unknown, fallback: number, max = Number.MAX_SAFE_INTEGER) {
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > max) throw new CmsValidationError("Invalid pagination");
  return parsed;
}

function assetTranslationSource(database: Database, id: string, revision: number, link: boolean, value: string | null | undefined, copyFrom?: string) {
  const prefix = link ? "cms.link." : "cms.storage.";
  const source = value?.trim() ? { [link ? "title" : "alt"]: value } : {};
  return prepareCmsTranslationSource(database, {
    key: prefix + id, owner: "asset", id, revision, source,
    copyKey: copyFrom ? prefix + copyFrom : undefined,
  }, { initiallyEmpty: revision === 1 });
}

function optionalText(value: unknown, field: string, max: number) {
  return value === undefined || value === null || value === "" ? null : text(value, field, max)!;
}

function optionalInteger(value: unknown, field: string) {
  if (value === undefined || value === null || value === "") return null;
  return integer(value, field, 1);
}

function assertStoragePath(value: unknown, field: string) {
  if (value === undefined) return;
  try {
    storageLogicalPath(value);
  } catch {
    throw new CmsValidationError(`Invalid ${field}`);
  }
}

async function assertDirectoryDepth(database: Database, sourceId: string, parentId: string | null, subtree: number) {
  const db = orm(database);
  const rows = (
    await db
      .table("cms_asset_directories")
      .select("id", "parent_id")
      .where("source_id", sourceId)
      .getResult<{ id: string; parent_id: string | null }>()
  ).results;
  assertDirectoryDepthRows(rows, parentId, subtree);
}

function assertDirectoryDepthRows(rows: readonly { id: string; parent_id: string | null }[], parentId: string | null, subtree: number) {
  const byId = new Map(rows.map((row) => [row.id, row.parent_id]));
  let cursor = parentId;
  let depth = 0;
  const seen = new Set<string>();
  while (cursor) {
    if (seen.has(cursor)) throw new CmsConflictError("Asset directory hierarchy contains a cycle");
    seen.add(cursor);
    depth += 1;
    cursor = byId.get(cursor) ?? null;
  }
  if (depth + subtree > 20) throw new CmsConflictError("Asset directory depth cannot exceed 20");
}

function subtreeDepth(rows: readonly { id: string; parent_id: string | null }[], root: string) {
  const children = new Map<string, string[]>();
  for (const row of rows) {
    if (!row.parent_id) continue;
    children.set(row.parent_id, [...(children.get(row.parent_id) ?? []), row.id]);
  }
  let max = 1;
  const pending = [{ id: root, depth: 1 }];
  const seen = new Set<string>();
  while (pending.length) {
    const item = pending.pop()!;
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    max = Math.max(max, item.depth);
    for (const child of children.get(item.id) ?? []) pending.push({ id: child, depth: item.depth + 1 });
  }
  return max;
}

function directoryName(value: unknown) {
  const name = text(value, "name", 255)!;
  if (name === "." || name === ".." || name.includes("/") || name.includes("\\")) throw new CmsValidationError("Invalid directory name");
  return name;
}
