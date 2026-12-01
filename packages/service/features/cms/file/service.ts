import { orm } from "@platform/database/builder.ts";
import { expr, increment } from "@platform/database/expression.ts";
import type { Database } from "@platform/capability/contracts.ts";
import { isDatabaseConstraintError } from "../../../common/database/error.ts";
import { findReadyPublicStorageEntry } from "../../../common/storage/service.ts";
import { assetProvider, assetResourceDriverAddress, assetResourceDriverPublicFile, siteStorageMountKey } from "../asset/providers.ts";
import { hasHeaderBreak, isLiteralPublicPath, isSameSitePath } from "../public-path.ts";
import { writeStaticOverrideMutation } from "../page/static-override-work.ts";
import {
  CmsConflictError,
  CmsNotFoundError,
  CmsValidationError,
  integer,
  uuid,
} from "../shared.ts";
import { cmsConfigFrom, cmsSiteOwnerId, readDomainsRecord } from "../site/document.ts";
import { detachIndexNowFile } from "../domain/service.ts";
import { requireOperationalSite } from "../site/lifecycle.ts";
import type { AssetPublicFileDriver } from "@service/features/cms/contract/asset-driver.ts";
import type { CmsRecordStatus } from "@service/features/cms/contract/record-status.ts";
import { siteFileAllowsRobots, siteFileStoresContentType } from "@service/features/cms/contract/site-file.ts";
import { isSiteFileAssetContent, siteFileContent, siteFileContentKind, type CmsSiteFileContent } from "./content.ts";

type Row = Readonly<{
  id: string;
  domain_id: string | null;
  path: string;
  content_json: string;
  content_type: string | null;
  status: CmsRecordStatus;
  revision: number;
  created_at: string;
  updated_at: string;
}>;

export type CmsSiteFile = Readonly<{
  id: string;
  siteId: string;
  domainId: string | null;
  path: string;
  content: CmsSiteFileContent;
  contentType: string | null;
  status: CmsRecordStatus;
  revision: number;
  createdAt: string;
  updatedAt: string;
}>;

type SiteFileAssetRow = Readonly<{
  driver: AssetPublicFileDriver;
  resourceId: string;
}>;

const reservedPaths = ["/manifest.webmanifest", "/browserconfig.xml"];

export function createCmsSiteFileService(database: Database, staticPaths?: ReadonlySet<string>) {
  return {
    async list(siteIdInput: string | undefined) {
      await requireOperationalSite(database, siteIdInput);
      const db = orm(database);
      const rows = await db.table("cms_files").orderBy("path").orderBy("id").getResult<Row>();
      return rows.results.map(map);
    },
    async get(idInput: string) {
      const db = orm(database);
      const row = await db.table("cms_files").where("id", uuid(idInput, "siteFileId"))
        .first<Row>();
      return row ? map(row) : undefined;
    },
    async resolveIds(siteIdInput: string | undefined, ids: readonly string[]) {
      await requireOperationalSite(database, siteIdInput);
      const uniqueIds = [...new Set(ids.map((id) => uuid(id, "siteFileId")))];
      if (uniqueIds.length < 1 || uniqueIds.length > 100) throw new CmsValidationError("Invalid site file ids");
      const db = orm(database);
      const rows = await db.table("cms_files").whereIn("id", uniqueIds).getResult<Row>();
      const files = new Map(rows.results.map((row) => [row.id, map(row)]));
      return uniqueIds.flatMap((id) => {
        const file = files.get(id);
        return file ? [file] : [];
      });
    },
    async create(siteIdInput: string | undefined, input: Record<string, unknown>) {
      await requireOperationalSite(database, siteIdInput);
      const domainId = optionalUuid(input.domainId, "domainId");
      await requireDomain(database, domainId);
      const normalized = await normalize(database, input);
      await ensureAvailable(database, domainId, normalized.path);
      const id = crypto.randomUUID();
      const now = new Date().toISOString();
      let work;
      try {
        const db = orm(database);
        const statement = db
          .table("cms_files")
          .insert({
            id,
            domain_id: domainId,
            path: normalized.path,
            content_json: JSON.stringify(normalized.content),
            content_type: normalized.contentType,
            status: normalized.status,
            revision: 1,
            created_at: now,
            updated_at: now,
          })
          .statement();
        work = (await writeStaticOverrideMutation(database, statement, staticPaths, "files", [{ path: normalized.path, domainId }])).staticOverrideWork;
      } catch (error) {
        if (isDatabaseConstraintError(error, "unique")) {
          throw new CmsConflictError("CMS site file path already exists in this scope");
        }
        throw error;
      }
      return { ...required(await this.get(id)), ...(work ? { staticOverrideWork: work } : {}) };
    },
    async update(idInput: string, input: Record<string, unknown>) {
      const id = uuid(idInput, "siteFileId");
      const db = orm(database);
      const current = await db.table("cms_files").where("id", id).first<Row>();
      if (!current) throw new CmsNotFoundError("CMS site file not found");
      await requireOperationalSite(database);
      const expected = revision(input.expectedRevision);
      if (expected !== Number(current.revision)) throw new CmsConflictError("CMS site file revision conflict");
      const domainId = input.domainId === undefined ? current.domain_id : optionalUuid(input.domainId, "domainId");
      await requireDomain(database, domainId);
      const normalized = await normalize(
        database,
        {
          path: input.path ?? current.path,
          content: input.content ?? JSON.parse(current.content_json),
          contentType: input.contentType === undefined ? current.content_type : input.contentType,
        },
      );
      await ensureAvailable(database, domainId, normalized.path, id);
      let result;
      let work;
      try {
        const db = orm(database);
        const statement = db
          .table("cms_files")
          .where("id", id)
          .where("revision", expected)
          .update({
            domain_id: domainId,
            path: normalized.path,
            content_json: JSON.stringify(normalized.content),
            content_type: normalized.contentType,
            status: normalized.status,
            revision: increment("revision", 1),
            updated_at: new Date().toISOString(),
          })
          .statement();
        ({ result, staticOverrideWork: work } = await writeStaticOverrideMutation(database, statement, staticPaths, "files",
          [{ path: current.path, domainId: current.domain_id }, { path: normalized.path, domainId }]));
      } catch (error) {
        if (isDatabaseConstraintError(error, "unique")) {
          throw new CmsConflictError("CMS site file path already exists in this scope");
        }
        throw error;
      }
      if (!result.rowsWritten) throw new CmsConflictError("CMS site file revision conflict");
      await detachIndexNowFile(database, id, domainId);
      return { ...required(await this.get(id)), ...(work ? { staticOverrideWork: work } : {}) };
    },
    async delete(idInput: string, expectedInput: unknown) {
      const id = uuid(idInput, "siteFileId");
      const expected = revision(expectedInput);
      const db = orm(database);
      const current = await db.table("cms_files").select("id", "path", "domain_id").where("id", id)
        .first<Pick<Row, "id" | "path" | "domain_id">>();
      if (!current) throw new CmsNotFoundError("CMS site file not found");
      await requireOperationalSite(database);
      const statement = db.table("cms_files").where("id", id).where("revision", expected).delete().statement();
      const { result, staticOverrideWork } = await writeStaticOverrideMutation(database, statement, staticPaths, "files",
        [{ path: current.path, domainId: current.domain_id }]);
      if (!result.rowsWritten) {
        const db = orm(database);
        if (await db.table("cms_files").select("id").where("id", id).first()) {
          throw new CmsConflictError("CMS site file revision conflict");
        }
        throw new CmsNotFoundError("CMS site file not found");
      }
      await detachIndexNowFile(database, id);
      return { id, deleted: true as const, ...(staticOverrideWork ? { staticOverrideWork } : {}) };
    },
  };
}

async function normalize(database: Database, input: Record<string, unknown>) {
  const path = normalizePath(input.path);
  const folded = path.toLowerCase();
  if (/^\/sitemap[^/]*\.xml$/.test(folded) || reservedPaths.includes(folded)) {
    throw new CmsValidationError("path is reserved for a Web-generated document");
  }
  if (!isLiteralPublicPath(path)) throw new CmsValidationError("path must use English letters, numbers, and hyphens");
  const content = siteFileContent(input.content);
  const kind = siteFileContentKind(content);
  if (folded === "/robots.txt" && !siteFileAllowsRobots(kind)) {
    throw new CmsValidationError("robots.txt must be a text SiteFile");
  }
  if (isSiteFileAssetContent(content)) await requireSiteFileAsset(database, content.id);
  return {
    path,
    content,
    contentType: siteFileStoresContentType(kind) ? mediaType(input.contentType) : null,
    status: "active" as const,
  };
}

async function loadSiteFileAsset(
  database: Database,
  assetId: string,
): Promise<SiteFileAssetRow | undefined> {
  const db = orm(database);
  const row = await db
    .table("cms_asset_resource_extensions")
    .as("e")
    .project(expr.col("e.resource_id"), expr.col("s.provider_key"))
    .join(
      "cms_asset_sources",
      "s",
      expr.all(
        expr.eq(expr.col("s.id"), expr.col("e.source_id")),
        expr.eq(expr.col("s.status"), "active"),
      ),
    )
    .where(expr.all(expr.eq(expr.col("e.id"), assetId), expr.eq(expr.col("e.status"), "active")))
    .first<{ resource_id: string; provider_key: string }>();
  if (!row) return undefined;
  const driver = assetResourceDriverPublicFile(assetProvider(row.provider_key).resourceDriverKey);
  if (!driver) return undefined;
  return { driver, resourceId: row.resource_id };
}

async function requireSiteFileAsset(database: Database, assetId: string) {
  const asset = await loadSiteFileAsset(database, assetId);
  if (!asset) throw new CmsValidationError("CMS Asset must exist, be active, and provide a public file");
  if (assetResourceDriverAddress(asset.driver) === "storage") await requirePublicStorageEntry(database, asset.resourceId);
}

async function requirePublicStorageEntry(database: Database, entryId: string) {
  const entry = await findReadyPublicStorageEntry(database, {
    id: entryId,
    storageKey: "default",
    mountKey: siteStorageMountKey(),
  });
  if (!entry) throw new CmsValidationError("Storage file must exist, be ready, and be public");
}

async function requireDomain(database: Database, id: string | null) {
  if (!id) return;
  const domains = await readDomainsRecord(cmsConfigFrom(database));
  if (!domains.value.items.some((domain) => domain.id === id)) {
    throw new CmsConflictError("CMS site file domain must belong to the site");
  }
}

async function ensureAvailable(
  database: Database,
  domainId: string | null,
  path: string,
  exclude?: string,
) {
  const predicates = ["path=?", domainId ? "domain_id=?" : "domain_id is null"];
  const values: unknown[] = [path, ...(domainId ? [domainId] : [])];
  if (exclude) {
    predicates.push("id<>?");
    values.push(exclude);
  }
  const db = orm(database);
  if (
    await db
      .table("cms_files")
      .selectRaw("id")
      .whereRaw(predicates.join(" and "))
      .limitRaw("1")
      .statement(...values)
      .first()
  ) {
    throw new CmsConflictError("CMS site file path already exists in this scope");
  }
}

function normalizePath(value: unknown) {
  if (typeof value !== "string") throw new CmsValidationError("Invalid SiteFile path");
  const trimmed = value.trim();
  const rooted = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  const collapsed = rooted.replace(/\/{2,}/g, "/");
  const path = collapsed.length > 1 ? collapsed.replace(/\/+$/, "") : collapsed;
  if (!path.startsWith("/") || path.includes("..") || path.includes("?") || path.includes("#") || hasHeaderBreak(path) || !isSameSitePath(path)) {
    throw new CmsValidationError("path must be a safe absolute path");
  }
  if (path.length > 512) throw new CmsValidationError("path must be 512 characters or less");
  return path;
}

function optionalUuid(value: unknown, field: string) {
  return value === undefined || value === null || value === "" ? null : uuid(value, field);
}

function revision(value: unknown) {
  return integer(value, "expectedRevision", 1);
}

function map(row: Row): CmsSiteFile {
  return {
    id: row.id,
    siteId: cmsSiteOwnerId,
    domainId: row.domain_id,
    path: row.path,
    content: siteFileContent(JSON.parse(row.content_json)),
    contentType: row.content_type,
    status: row.status,
    revision: Number(row.revision),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function required(value: CmsSiteFile | undefined): CmsSiteFile {
  if (!value) throw new CmsNotFoundError("CMS site file not found");
  return value;
}

function mediaType(value: unknown) {
  if (typeof value !== "string") throw new CmsValidationError("Invalid contentType");
  const type = value.trim();
  if (!type || type.length > 255 || /[\u0000-\u001f\u007f]/.test(type) || !/^[^/\s]+\/[^/\s]+/.test(type)) {
    throw new CmsValidationError("Invalid contentType");
  }
  return type;
}
