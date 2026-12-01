import { unionAll } from "@platform/database/clauses.ts";
import { fromExpression } from "@platform/database/clauses.ts";
import { orm } from "@platform/database/builder.ts";
import { expr, increment } from "@platform/database/expression.ts";
import { entityTableExistsSql } from "@service/features/cms/entry/entity-presence.ts";
import type { Cache, Database, DatabaseStatement } from "@platform/capability/contracts.ts";
import { isStaleConfigError } from "../../../common/config/service.ts";
import { isDatabaseConstraintError } from "../../../common/database/error.ts";
import { maxCompoundSelectTerms, maxEntityReadBatchStatements } from "../../../common/database/limits.ts";
import {
  CmsConflictError,
  CmsNotFoundError,
  CmsValidationError,
  integer,
  status,
  text,
  uuid,
} from "../shared.ts";
import { assertEnabledLocaleSegment, assertPublicRouteSegment, joinRoutePath, publicRoutePathSql } from "../public-path.ts";
import { readCmsSiteLocales } from "../site/locales.ts";
import { cmsConfigFrom, cmsSiteOwnerId, cmsSyncCleanupConfigKey, merchantConfigKey } from "../site/document.ts";
import { requireOperationalSite } from "../site/lifecycle.ts";
import type { Translation } from "../../../common/translation/contracts.ts";
import { errorTemplateKey } from "@service/features/cms/contract/error-template.ts";
import { moduleKeyPattern } from "@service/features/cms/contract/manifest-rules.ts";
import { cmsModuleKindFixedVisibility, cmsModuleKindHasPages, cmsModuleKindsForbiddingPages, cmsModuleKindsUsingRoutePrefix, cmsModuleKindShowsVisibility, cmsModuleKindUsesRoutePrefix, isCmsModuleKind, type CmsModuleKind } from "@service/features/cms/contract/module-kind.ts";
import type { CmsRecordStatus } from "@service/features/cms/contract/record-status.ts";
import { isCmsVisibility, type CmsVisibility } from "@service/features/cms/contract/visibility.ts";
import { ownerTranslationKey } from "../field/owner-translation.ts";
import { parseFixedModuleSchema } from "../entry/fixed-config.ts";
import type { ManifestModule } from "../entry/fixed-schema.ts";
import { readEntryStorage } from "../entry/entity-layout.ts";
import { entityTableName } from "../entry/entity-lookup.ts";

export type CmsModuleDependencies = Readonly<{
  translation?: Translation;
  cache?: Cache;
}>;

const moduleSummaryColumns = `id,parent_key,key,name,group_key,type,visibility,route_prefix,default_template_key,sort_order,status,revision,created_at,updated_at,fixed_schema_json,(${entityTableExistsSql()}) as has_entity_table`;

export function createCmsModuleService(database: Database, dependencies: CmsModuleDependencies = {}) {
  const config = cmsConfigFrom(database, dependencies.cache);
  return {
    async list(siteIdInput: string | undefined, input: Readonly<{ offset?: number; limit?: number; keyword?: string; status?: string; openOnly?: boolean }>) {
      await requireOperationalSite(database, siteIdInput, config);
      const predicates: string[] = [];
      const values: unknown[] = [];
      if (input.keyword) {
        predicates.push("(instr(lower(name), ?) > 0 or instr(lower(key), ?) > 0)");
        values.push(input.keyword.toLowerCase(), input.keyword.toLowerCase());
      }
      if (input.status) {
        predicates.push("status=?");
        values.push(status(input.status));
      }
      const hiddenKinds = input.openOnly ? cmsModuleKindsForbiddingPages() : [];
      if (hiddenKinds.length) {
        predicates.push(`(type not in (${hiddenKinds.map(() => "?").join(", ")}) or visibility = 'public')`);
        values.push(...hiddenKinds);
      }
      const where = predicates.length ? `where ${predicates.join(" and ")}` : "";
      const pagination = input.limit === undefined ? "" : " limit ? offset ?";
      const pageValues = input.limit === undefined ? values : [...values, input.limit, input.offset ?? 0];
      const db = orm(database);
      const statements = [db
        .table(fromExpression(`cms_modules ${where}`))
        .selectRaw(`${moduleSummaryColumns}, 0 as entry_count`)
        .orderByRaw(`sort_order, key${pagination}`)
        .statement(...pageValues)];
      if (input.limit !== undefined) statements.push(db
        .table(fromExpression(`cms_modules ${where}`))
        .selectRaw("count(*) as count")
        .statement(...values));
      const [page, total] = await database.batch(statements);
      const rows = (page?.results ?? []) as ModuleRow[];
      const counts = await entityEntryCounts(database, rows);
      return { items: rows.map((row) => toModule({ ...row, entry_count: counts.get(row.id) ?? row.entry_count })), total: input.limit === undefined ? rows.length : Number((total?.results?.[0] as { count?: number } | undefined)?.count ?? 0) };
    },
    async get(idInput: string) {
      const db = orm(database);
      const row = await db
        .table("cms_modules")
        .selectRaw(`${moduleSummaryColumns}, 0 as entry_count`)
        .whereRaw("id=?")
        .statement(uuid(idInput, "moduleId"))
        .first<ModuleRow>();
      if (!row) return undefined;
      const counts = await entityEntryCounts(database, [row]);
      return toModule({ ...row, entry_count: counts.get(row.id) ?? row.entry_count });
    },
    async create(siteIdInput: string | undefined, input: Record<string, unknown>, fieldSchema?: ManifestModule) {
      await requireOperationalSite(database, siteIdInput, config);
      const key = moduleKey(input.key);
      if (fieldSchema) parseFixedModuleSchema(JSON.stringify(fieldSchema), key);
      const parentKey = input.parentKey == null || input.parentKey === "" ? null : moduleKey(input.parentKey);
      const parent = parentKey && parentKey !== key ? await findByKey(database, parentKey) : undefined;
      if (parentKey && parentKey !== key && !parent) throw new CmsNotFoundError("CMS parent module not found");
      const type = moduleType(input.type);
      const visibility = moduleVisibility(type, input.visibility);
      const routePrefix = routePrefixForModule(key, type, input.routePrefix, "");
      if (!cmsModuleKindUsesRoutePrefix(type) && input.routePrefix) throw new CmsValidationError("Model modules cannot declare a route prefix");
      if (routePrefix) assertPublicRouteSegment(routePrefix, "routePrefix");
      const locales = await readCmsSiteLocales(database);
      if (routePrefix && locales) assertEnabledLocaleSegment(routePrefix, locales.supportedLocales, "routePrefix");
      const defaultTemplateKey = cmsModuleKindUsesRoutePrefix(type) ? text(input.defaultTemplateKey ?? `${key}.default`, "defaultTemplateKey", 128) : null;
      if (defaultTemplateKey === errorTemplateKey) throw new CmsValidationError("The error template cannot be used by a page");
      const id = crypto.randomUUID();
      const now = new Date().toISOString();
      try {
        const db = orm(database);
        const insert = db
          .table("cms_modules")
          .insert({
            id,
            parent_key: parentKey,
            key,
            name: text(input.name, "name", 128),
            group_key: parent?.group_key ?? key,
            type,
            visibility,
            route_prefix: routePrefix,
            default_template_key: defaultTemplateKey,
            sort_order: input.sortOrder === undefined ? 0 : integer(input.sortOrder, "sortOrder", 0),
            status: status(input.status),
            revision: 1,
            created_at: now,
            updated_at: now,
            fixed_schema_json: JSON.stringify(fieldSchema ?? {}),
          })
          .statement();
        await batchOutsideModuleSyncCleanup(database, key, [insert]);
      } catch (error) {
        if (isDatabaseConstraintError(error, "unique")) throw new CmsConflictError("CMS module key already exists");
        throw error;
      }
      return required(await this.get(id));
    },
    async update(idInput: string, input: Record<string, unknown>) {
      const id = uuid(idInput, "moduleId");
      const db = orm(database);
      const current = await db.table("cms_modules").where("id", id).first<ModuleRow>();
      if (!current) throw new CmsNotFoundError("CMS module not found");
      await requireOperationalSite(database, undefined, config);
      const expected = integer(input.expectedRevision, "expectedRevision", 1);
      const key = current.key;
      const parentKey = input.parentKey === undefined ? current.parent_key ?? null : input.parentKey == null || input.parentKey === "" ? null : moduleKey(input.parentKey);
      const parent = parentKey && parentKey !== key ? await findByKey(database, parentKey) : undefined;
      if (parentKey && parentKey !== key && !parent) throw new CmsNotFoundError("CMS parent module not found");
      if (parent && await isDescendant(database, current.key, parent.key)) throw new CmsConflictError("CMS module parent cycle");
      const type = input.type === undefined ? current.type : moduleType(input.type);
      const visibility = moduleVisibility(type, input.visibility, current.visibility);
      if (!cmsModuleKindUsesRoutePrefix(type) && input.routePrefix) throw new CmsValidationError("Model modules cannot declare a route prefix");
      const routePrefix = routePrefixForModule(
        current.key,
        type,
        input.routePrefix,
        cmsModuleKindUsesRoutePrefix(type) ? current.route_prefix : "",
      );
      if (routePrefix) assertPublicRouteSegment(routePrefix, "routePrefix");
      const locales = await readCmsSiteLocales(database);
      if (routePrefix && locales) assertEnabledLocaleSegment(routePrefix, locales.supportedLocales, "routePrefix");
      if (input.skipEmptyRoutePrefixCheck !== true) {
        await assertEmptyRoutePrefixRemains(database, id, type, routePrefix, false);
      }
      await assertModuleKeepsHomePage(database, id, type, routePrefix);
      const now = new Date().toISOString();
      const groupKey = parent?.group_key ?? current.key;
      const defaultTemplateKey = cmsModuleKindUsesRoutePrefix(type) ? input.defaultTemplateKey === undefined ? current.default_template_key ?? null : text(input.defaultTemplateKey, "defaultTemplateKey", 128) : null;
      if (input.defaultTemplateKey !== undefined && defaultTemplateKey === errorTemplateKey) throw new CmsValidationError("The error template cannot be used by a page");
      const statements: DatabaseStatement[] = [];
      const parentGuard = parentKey !== current.parent_key
        ? await checkModuleEntryParents(database, id, parentKey === key ? id : parent?.id)
        : "";
      if (parentKey !== current.parent_key) {
        const db = orm(database);
        statements.push(db.table().selectRaw(`1 * (case when exists (select 1 from cms_modules where id=? and revision=?${parentGuard}) then 1 else json_extract('module parent changed', '$') end) as valid`).statement(id, expected));
        if (parent) {
          const db = orm(database);
          statements.push(db.table().selectRaw("1 * (case when exists (select 1 from cms_modules where id=? and key=? and group_key=?)\n            and not exists (select 1 from descendants where key=?) then 1 else json_extract('module parent changed', '$') end) as valid").withRaw("recursive descendants(key) as (\n            select key from cms_modules where parent_key=? and key<>parent_key\n            union select child.key from cms_modules child join descendants on child.parent_key=descendants.key\n          )").statement(current.key, parent.id, parent.key, groupKey, parent.key));
        }
      }
      if (groupKey !== current.group_key) {
        const db = orm(database);
        statements.push(db
          .table("cms_modules")
          .updateRaw("group_key=?,updated_at=?")
          .whereRaw(
            "key in (select key from descendants) and exists (select 1 from (select distinct id from cms_modules where id=? and revision=?) as expected_module)",
          )
          .withRaw(
            "recursive descendants(key) as (select key from cms_modules where parent_key=? and key<>parent_key union select child.key from cms_modules child join descendants parent on child.parent_key=parent.key)",
          )
          .statement(current.key, groupKey, now, id, expected));
      }
      if (routePrefix !== current.route_prefix) {
        const db = orm(database);
        const pages = await db
          .table("cms_pages")
          .select("route_key")
          .where("module_id", id)
          .getResult<{ route_key: string }>();
        for (const page of pages.results) {
          const joined = joinRoutePath(routePrefix, page.route_key);
          assertPublicRouteSegment(joined);
          if (locales) assertEnabledLocaleSegment(joined, locales.supportedLocales);
        }
        const pathSql = publicRoutePathSql("?", "route_key");
        statements.push(db
          .table("cms_pages")
          .updateRaw(`route_prefix=?,route_path=${pathSql}`)
          .whereRaw("module_id=? and exists (select 1 from cms_modules where id=? and revision=?)")
          .statement(
            routePrefix,
            ...Array(pathSql.split("?").length - 1).fill(routePrefix),
            id,
            id,
            expected,
          ));
      }
      statements.push(db
        .table("cms_modules")
        .where("id", id)
        .where("revision", expected)
        .update({
          parent_key: parentKey,
          name: input.name === undefined ? current.name : text(input.name, "name", 128),
          group_key: groupKey,
          type,
          visibility,
          route_prefix: routePrefix,
          default_template_key: defaultTemplateKey,
          sort_order:
            input.sortOrder === undefined
              ? current.sort_order
              : integer(input.sortOrder, "sortOrder", 0),
          status: input.status === undefined ? current.status : status(input.status),
          revision: increment("revision", 1),
          updated_at: now,
        })
        .statement());
      let results;
      try {
        results = await database.batch(statements);
      } catch (error) {
        if (parentKey !== current.parent_key) {
          const db = orm(database);
          if (parentGuard && !await db.table().selectRaw("1 as present").whereRaw(`1=1${parentGuard}`).first()) throw new CmsConflictError("Existing entry parents do not match the new parent module");
          if ((await findByKey(database, key))?.revision !== expected || (parent && ((await findByKey(database, parent.key))?.group_key !== groupKey || await isDescendant(database, key, parent.key)))) {
            throw new CmsConflictError("CMS module parent changed");
          }
        }
        if (isDatabaseConstraintError(error, "unique")) throw new CmsConflictError("CMS page path already exists");
        throw error;
      }
      if (!results.at(-1)?.rowsWritten) throw new CmsConflictError("CMS module revision conflict");
      if (!cmsModuleKindHasPages(type)) await db.table("cms_seo_modules").where("module_id", id).delete().run();
      return required(await this.get(id));
    },
    async delete(idInput: string, expectedInput: unknown) {
      const id = uuid(idInput, "moduleId");
      const db = orm(database);
      const current = await db.table("cms_modules").where("id", id).first<ModuleRow>();
      if (!current) throw new CmsNotFoundError("CMS module not found");
      await requireOperationalSite(database, undefined, config);
      const expected = integer(expectedInput, "expectedRevision", 1);
      await assertModuleKeepsHomePage(database, id, "model", "");
      const children = await db
        .table("cms_modules")
        .project({ expression: expr.aggregate("count"), as: "count" })
        .where(
          expr.all(
            expr.eq(expr.col("parent_key"), current.key),
            expr.ne(expr.col("key"), expr.col("parent_key")),
          ),
        )
        .first<{ count: number }>();
      const storage = await readEntryStorage(database, id);
      const entity = storage?.layout;
      const entityTable = entity ? `"${entity.table.replaceAll('"', '""')}"` : undefined;
      const entryTable = entityTable;
      if (Number(children?.count ?? 0) || entryTable && await db
        .table(fromExpression(entryTable))
        .selectRaw("1 as present")
        .whereRaw("module_id=?")
        .limitRaw("1")
        .statement(id)
        .first()) {
        throw new CmsConflictError("CMS module delete is blocked by child modules or entries");
      }
      await assertEmptyRoutePrefixRemains(database, id, "model", "", true);
      const fixedCleanup: DatabaseStatement[] = [];
      if (storage) for (const table of ["cms_index_references"]) {
        const db = orm(database);
        if (await db
          .table("sqlite_master")
          .selectRaw("1 as present")
          .whereRaw("type='table' and name=?", table)
          .first()) {
          const db = orm(database);
          fixedCleanup.push(db
            .table(fromExpression(table))
            .deleteFrom()
            .whereRaw(
              "owner_type='siteModule' and owner_id=? and exists (select 1 from cms_modules where id=? and revision=?)",
            )
            .statement(id, id, expected));
        }
      }
      if (Number(current.revision) !== expected) throw new CmsConflictError("CMS module revision conflict");
      const removeTemplate = await config.prepareDelete(merchantConfigKey(id));
      const results = await batchOutsideModuleSyncCleanup(database, current.key, [
        ...(entityTable ? [db.table().selectRaw(`1 * (case when not exists (select 1 from ${entityTable} where module_id=?) then 1 else json_extract('module has entries', '$') end) as valid`).statement(id)] : []),
        ...fixedCleanup,
        db
          .table("cms_modules")
          .where("id", id)
          .where("revision", expected)
          .delete()
          .statement(),
        db.table().selectRaw("1 * (case when not exists (select 1 from cms_modules where id=?) then 1 else json_extract('module revision changed', '$') end) as valid", id).statement(),
        ...removeTemplate.statements,
      ]);
      await removeTemplate.complete(results.slice(-removeTemplate.statements.length));
      if (!results.at(-removeTemplate.statements.length - 2)?.rowsWritten) throw new CmsConflictError("CMS module revision conflict");
      if (dependencies.translation) await dependencies.translation.clear({ key: ownerTranslationKey("siteModule", id) });
      return { id, deleted: true as const };
    },
  };
}

async function batchOutsideModuleSyncCleanup(database: Database, key: string, statements: readonly DatabaseStatement[]) {
  const guard = orm(database).table("config_records")
    .updateRaw("visibility='stale'")
    .whereRaw("key=? and deleted_at is null and json_extract(value_raw,'$.kind') in ('fields','module') and json_extract(value_raw,'$.moduleKey')=?", cmsSyncCleanupConfigKey, key)
    .statement();
  try {
    return (await database.batch([guard, ...statements])).slice(1);
  } catch (error) {
    if (isStaleConfigError(error)) throw new CmsConflictError("CMS module cleanup is pending");
    throw error;
  }
}

export async function checkModuleEntryParents(database: Database, moduleId: string, parentModuleId?: string) {
  const source = await readEntryStorage(database, moduleId);
  if (!source) return "";
  const target = parentModuleId === moduleId ? source : parentModuleId ? await readEntryStorage(database, parentModuleId) : undefined;
  const quoted = (name: string) => '"' + name.replaceAll('"', '""') + '"';
  const invalid = target ? ` and not exists (select 1 from ${quoted(target.layout.table)} p where p.id=e.parent_entry_id)` : "";
  const guard = ` and not exists (select 1 from ${quoted(source.layout.table)} e where e.parent_entry_id is not null${invalid})`;
  if (!await orm(database).table().selectRaw("1 as present").whereRaw(`1=1${guard}`).first()) {
    throw new CmsConflictError("Existing entry parents do not match the new parent module");
  }
  return guard;
}

export async function assertOpenCmsModule(database: Database, moduleId: string) {
  const db = orm(database);
  const row = await db
    .table("cms_modules")
    .select("type", "visibility")
    .where("id", uuid(moduleId, "moduleId"))
    .first<{ type: string; visibility: string }>();
  assertOpenModuleVisibility(row);
}

export function assertOpenModuleVisibility(row: { type: string; visibility: string } | null) {
  if (!row || (cmsModuleKindShowsVisibility(row.type) && row.visibility !== "public")) throw new CmsNotFoundError("CMS module not found");
}

type ModuleRow = Readonly<{
  id: string;
  parent_key: string | null;
  key: string;
  name: string;
  group_key: string;
  type: CmsModuleKind;
  visibility: string;
  route_prefix: string;
  default_template_key: string | null;
  sort_order: number;
  status: CmsRecordStatus;
  revision: number;
  created_at: string;
  updated_at: string;
  entry_count?: number;
  has_entity_table?: number;
  fixed_schema_json: string;
}>;

async function entityEntryCounts(database: Database, rows: readonly ModuleRow[]) {
  const counts = new Map(rows.filter((row) => row.has_entity_table).map((row) => [row.id, 0]));
  if (!counts.size) return counts;
  const selected = rows.flatMap((row) => row.has_entity_table ? [entityTableName(row)] : []);
  const statements = [];
  for (let offset = 0; offset < selected.length; offset += maxCompoundSelectTerms) {
    const chunk = selected.slice(offset, offset + maxCompoundSelectTerms);
    const branches = chunk.map(module => orm(database)
      .table(module.table)
      .selectRaw("? as module_id,count(*) as count", module.id)
      .whereRaw("module_id=?", module.id));
    statements.push(unionAll(branches).statement());
  }
  for (let offset = 0; offset < statements.length; offset += maxEntityReadBatchStatements) {
    const results = await database.batch(statements.slice(offset, offset + maxEntityReadBatchStatements));
    for (const row of results.flatMap((result) => result.results ?? []) as { module_id: string; count: number }[]) counts.set(row.module_id, Number(row.count));
  }
  return counts;
}

function toModule(row: ModuleRow) {
  const definition = JSON.parse(row.fixed_schema_json);
  return {
    id: row.id,
    siteId: cmsSiteOwnerId,
    parentKey: row.parent_key,
    key: row.key,
    name: row.name,
    groupKey: row.group_key,
    type: row.type,
    visibility: moduleVisibilityValue(row.visibility),
    routePrefix: row.route_prefix,
    defaultTemplateKey: row.default_template_key,
    sortOrder: Number(row.sort_order),
    status: row.status,
    revision: Number(row.revision),
    view: definition.view === "tree" ? "tree" as const : "table" as const,
    listCreatedAt: definition.listCreatedAt === "desc" ? "desc" as const : "asc" as const,
    ...(Array.isArray(definition.categoryLists) ? { categoryLists: definition.categoryLists } : {}),
    entryCount: Number(row.entry_count ?? 0),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function findByKey(database: Database, key: string) {
  const db = orm(database);
  return db
    .table("cms_modules")
    .selectRaw(moduleSummaryColumns)
    .whereRaw("key=?")
    .statement(key)
    .first<ModuleRow>();
}

async function isDescendant(database: Database, ancestorKey: string, candidateKey: string) {
  const db = orm(database);
  const row = await db
    .table("descendants")
    .selectRaw("1 as found")
    .whereRaw("key=?")
    .limitRaw("1")
    .withRaw(
      "recursive descendants(key) as (select key from cms_modules where parent_key=? and key<>parent_key union select child.key from cms_modules child join descendants parent on child.parent_key=parent.key)",
    )
    .statement(ancestorKey, candidateKey)
    .first();
  return Boolean(row);
}

export function routePrefixForModule(key: string, type: CmsModuleKind, requested: unknown, current: string) {
  if (!cmsModuleKindUsesRoutePrefix(type)) return "";
  const routePrefix = requested === undefined ? current : text(requested ?? "", "routePrefix", 255, true) ?? "";
  if (key !== "page") return routePrefix;
  if (requested !== undefined && routePrefix) throw new CmsValidationError("The page module route prefix stays empty.");
  return "";
}

function moduleKey(value: unknown) {
  const result = text(value, "key", 128)!;
  if (!moduleKeyPattern.test(result)) throw new CmsValidationError("Invalid module key");
  return result;
}

export function moduleType(value: unknown): CmsModuleKind {
  if (typeof value !== "string" || !isCmsModuleKind(value)) throw new CmsValidationError("CMS module type must be model or page");
  return value;
}

export function moduleVisibility(type: CmsModuleKind, value: unknown, current?: string): CmsVisibility {
  const fixed = cmsModuleKindFixedVisibility(type);
  if (fixed) return fixed;
  if (value === undefined) return moduleVisibilityValue(current ?? "public");
  return moduleVisibilityValue(value);
}

function moduleVisibilityValue(value: unknown): CmsVisibility {
  if (!isCmsVisibility(value)) throw new CmsValidationError("CMS module visibility must be private or public");
  return value;
}

async function assertEmptyRoutePrefixRemains(
  database: Database,
  moduleId: string,
  nextType: CmsModuleKind,
  nextPrefix: string,
  onlyWhenRemoving: boolean,
) {
  if (cmsModuleKindUsesRoutePrefix(nextType) && nextPrefix === "") return;
  if (onlyWhenRemoving) {
    const db = orm(database);
    const current = await db
      .table("cms_modules")
      .select("type", "route_prefix")
      .where("id", moduleId)
      .first<{ type: string; route_prefix: string }>();
    if (!current || !isCmsModuleKind(current.type) || !cmsModuleKindUsesRoutePrefix(current.type) || current.route_prefix !== "") return;
  }
  const routeKinds = cmsModuleKindsUsingRoutePrefix();
  const db = orm(database);
  const other = await db
    .table("cms_modules")
    .selectRaw("id")
    .whereRaw(`type in (${routeKinds.map(() => "?").join(", ")}) and route_prefix='' and id<>?`)
    .limitRaw("1")
    .statement(...routeKinds, moduleId)
    .first();
  if (!other) throw new CmsValidationError("A page module with an empty route prefix is required");
}

async function assertModuleKeepsHomePage(database: Database, moduleId: string, nextType: CmsModuleKind, nextPrefix: string) {
  if (cmsModuleKindUsesRoutePrefix(nextType) && nextPrefix === "") return;
  const db = orm(database);
  const home = await db
    .table("cms_pages")
    .project(expr.col("id"))
    .where(expr.all(expr.eq(expr.col("module_id"), moduleId), expr.eq(expr.col("route_path"), "/")))
    .limit(1)
    .first();
  if (home) throw new CmsConflictError("CMS home page cannot be deleted");
}

function required<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("CMS module result is missing");
  return value;
}

export type CachedModule = Readonly<{
  id: string;
  key: string;
  name: string;
  parentKey: string | null;
  type: CmsModuleKind;
  visibility: CmsVisibility;
  routePrefix: string;
  defaultTemplateKey: string | null;
  sortOrder: number;
  status: CmsRecordStatus;
  listCreatedAt?: "asc" | "desc";
  fixedSchemaJson: string;
  propertiesJson: string;
  entityActive: boolean;
}>;

export function createModuleCatalogReader(database: Database, cache: Cache | undefined) {
  let catalog: ReturnType<typeof readModuleCatalog> | undefined;
  return (prefetched?: string | null) => catalog ??= readModuleCatalog(database, cache, prefetched);
}

export type ModuleCatalogReader = ReturnType<typeof createModuleCatalogReader>;

export function moduleCatalogKey() {
  return "modules";
}

export async function readModuleCatalog(database: Database, cache: Cache | undefined, prefetched?: string | null): Promise<readonly CachedModule[]> {
  if (cache) {
    const cached = prefetched === undefined ? await cache.get(moduleCatalogKey()) : prefetched;
    const parsed = parseModuleCatalog(cached);
    if (parsed) return parsed;
  }
  const db = orm(database);
  const rows = await db
    .table("cms_modules")
    .selectRaw(
      `id, key, name, parent_key, type, visibility, route_prefix, default_template_key, sort_order, status, fixed_schema_json, properties_json, ${entityTableExistsSql()} as entity_active`,
    )
    .orderByRaw("sort_order, key")
    .getResult<{
      id: string;
      key: string;
      name: string;
      parent_key: string | null;
      type: CmsModuleKind;
      visibility: string;
      route_prefix: string;
      default_template_key: string | null;
      sort_order: number;
      status: CmsRecordStatus;
      fixed_schema_json: string;
      properties_json: string;
      entity_active: number;
    }>();
  const modules = rows.results.map((row) => ({
    id: row.id,
    key: row.key,
    name: row.name,
    parentKey: row.parent_key ?? null,
    type: row.type,
    visibility: moduleVisibilityValue(row.visibility),
    routePrefix: row.route_prefix,
    defaultTemplateKey: row.default_template_key,
    sortOrder: Number(row.sort_order),
    status: row.status,
    listCreatedAt: JSON.parse(row.fixed_schema_json).listCreatedAt === "desc" ? "desc" as const : "asc" as const,
    fixedSchemaJson: row.fixed_schema_json,
    propertiesJson: row.properties_json,
    entityActive: Number(row.entity_active) === 1,
  }));
  if (cache) await cache.put(moduleCatalogKey(), JSON.stringify(modules));
  return modules;
}

export async function refreshModuleCatalog(database: Database, cache: Cache) {
  const modules = await readModuleCatalog(database, undefined);
  await cache.put(moduleCatalogKey(), JSON.stringify(modules));
  await cache.delete("modules:open");
}

function parseModuleCatalog(value: string | null): readonly CachedModule[] | undefined {
  if (value === null) return undefined;
  try {
    const parsed = JSON.parse(value) as unknown;
    if (!Array.isArray(parsed) || !parsed.every(isCachedModule)) return undefined;
    return parsed;
  } catch {
    return undefined;
  }
}

function isCachedModule(value: unknown): value is CachedModule {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  return typeof row.id === "string"
    && typeof row.key === "string"
    && typeof row.name === "string"
    && (row.parentKey === null || (typeof row.parentKey === "string" && row.parentKey.length > 0))
    && typeof row.type === "string" && isCmsModuleKind(row.type)
    && (row.visibility === "public" || row.visibility === "private")
    && typeof row.routePrefix === "string"
    && (row.defaultTemplateKey === null || typeof row.defaultTemplateKey === "string")
    && typeof row.sortOrder === "number"
    && (row.status === "active" || row.status === "inactive")
    && (row.listCreatedAt === "asc" || row.listCreatedAt === "desc")
    && typeof row.fixedSchemaJson === "string"
    && typeof row.propertiesJson === "string"
    && typeof row.entityActive === "boolean";
}
