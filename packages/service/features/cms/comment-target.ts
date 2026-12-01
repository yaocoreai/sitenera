import { orm } from "@platform/database/builder.ts";
import type { Database } from "@platform/capability/contracts.ts";
import { isCmsModuleKind, type CmsModuleKind } from "@service/features/cms/contract/module-kind.ts";
import type { Config } from "../../common/config/contracts.ts";
import { cmsConfigFrom, cmsSiteOwnerId, readSiteRecord } from "./site/document.ts";
import { readEntryStorage } from "./entry/entity-layout.ts";
import { readEntityFields } from "./entry/entity-values.ts";
import { readEntryRows } from "./entry/entity-lookup.ts";

export type CommentTargetReason =
  | "missing"
  | "inactive-site"
  | "inactive-entry"
  | "inactive-module"
  | "inactive-page"
  | "private"
  | "unsupported";

export type CommentPublicTarget =
  | Readonly<{ available: true; title: string; href: string | null }>
  | Readonly<{ available: false }>;

export type CommentAdminTarget = Readonly<{
  available: boolean;
  title: string;
  href: string | null;
  reason: CommentTargetReason | null;
  moduleKey: string | null;
}>;

export async function readCommentPublicTarget(
  database: Database,
  config: Config,
  targetType: string,
  targetId: string,
): Promise<CommentPublicTarget> {
  const admin = await readCommentAdminTarget(database, config, targetType, targetId);
  if (!admin.available) return { available: false };
  return { available: true, title: admin.title, href: admin.href };
}

export async function readCommentAdminTarget(
  database: Database,
  config: Config,
  targetType: string,
  targetId: string,
): Promise<CommentAdminTarget> {
  if (targetType === "cms.site") return readSiteTarget(config, targetId);
  if (targetType === "cms.entry") return readEntryTarget(database, config, targetId);
  return adminTarget({ available: false, title: "", href: null, reason: "unsupported" });
}

async function readSiteTarget(config: Config, targetId: string): Promise<CommentAdminTarget> {
  if (targetId !== cmsSiteOwnerId) return adminTarget({ available: false, title: "", href: null, reason: "missing" });
  const site = await readSiteRecord(cmsConfigFrom(config));
  if (!site) return adminTarget({ available: false, title: "", href: null, reason: "missing" });
  const title = site.value.remark?.trim() || "Site";
  if (site.value.status !== "active") {
    return adminTarget({ available: false, title, href: null, reason: "inactive-site" });
  }
  return adminTarget({ available: true, title, href: "/", reason: null });
}

async function readEntryTarget(database: Database, config: Config, targetId: string): Promise<CommentAdminTarget> {
  const site = await readSiteRecord(cmsConfigFrom(config));
  if (!site) return adminTarget({ available: false, title: "", href: null, reason: "missing" });
  const entry = (await readEntryRows(database, [targetId])).get(targetId);
  if (!entry) return adminTarget({ available: false, title: "", href: null, reason: "missing" });
  const moduleId = String(entry.module_id);
  const db = orm(database);
  const module = await db
    .table("cms_modules")
    .select("key", "type", "status", "visibility")
    .where("id", moduleId)
    .first<{ key: string; type: string; status: string; visibility: string }>();
  if (!module) return adminTarget({ available: false, title: "", href: null, reason: "missing" });
  const page = entry.page_id == null ? null : await db
    .table("cms_pages")
    .select("status", "route_path")
    .where("id", entry.page_id)
    .first<{ status: string; route_path: string }>();
  const row: EntryAccessRow = { entry_id: targetId, entry_status: String(entry.status), module_id: moduleId, module_key: module.key, module_type: module.type, module_status: module.status, module_visibility: module.visibility, page_status: page?.status ?? null, route_path: page?.route_path ?? null };
  const title = await entryTitle(database, targetId, row.module_id);
  const href = row.page_status === "active" && row.route_path ? row.route_path : null;
  const moduleKey = row.module_key;
  if (site.value.status !== "active") {
    return adminTarget({ available: false, title, href, reason: "inactive-site" }, moduleKey);
  }
  if (row.module_status !== "active") {
    return adminTarget({ available: false, title, href, reason: "inactive-module" }, moduleKey);
  }
  if (row.entry_status !== "active") {
    return adminTarget({ available: false, title, href, reason: "inactive-entry" }, moduleKey);
  }
  const reason = commentEntryModuleReason(row);
  if (reason) return adminTarget({ available: false, title, href: null, reason }, moduleKey);
  return adminTarget({ available: true, title, href, reason: null }, moduleKey);
}

function adminTarget(
  value: Omit<CommentAdminTarget, "moduleKey">,
  moduleKey: string | null = null,
): CommentAdminTarget {
  return { ...value, moduleKey };
}

async function entryTitle(database: Database, entryId: string, moduleId: string) {
  const storage = await readEntryStorage(database, moduleId);
  if (storage) {
    const fields = (storage.layout.schema).fields.filter((item) => item.definition.visibility !== "private");
    const field = fields.find((item) => item.definition.summary === "title") ?? fields.find((item) => item.definition.displayName === true);
    if (!field) return "";
    const value = (await readEntityFields(database, storage.layout, [entryId], [field.key])).items.get(entryId)?.[field.key];
    return typeof value === "string" ? value.trim() : "";
  }
  return "";
}

type CommentModuleAccess = Readonly<{ module_type: string; page_status: string | null; module_visibility: string }>;


const commentModuleAvailability = {
  page: (row: CommentModuleAccess) => row.page_status !== "active" ? "inactive-page" as const : null,
  model: (row: CommentModuleAccess) => row.module_visibility !== "public" ? "private" as const : null,
} satisfies Record<CmsModuleKind, (row: CommentModuleAccess) => "inactive-page" | "private" | null>;

export function commentEntryModuleReason(row: CommentModuleAccess) {
  return isCmsModuleKind(row.module_type) ? commentModuleAvailability[row.module_type](row) : null;
}

type EntryAccessRow = Readonly<{
  entry_id: string;
  module_id: string;
  entry_status: string;
  module_key: string;
  module_type: string;
  module_status: string;
  module_visibility: string;
  page_status: string | null;
  route_path: string | null;
}>;
