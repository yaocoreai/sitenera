import { orm } from "@platform/database/builder.ts";
import { increment } from "@platform/database/expression.ts";
import type { Database, DatabaseStatement } from "@platform/capability/contracts.ts";
import type { JsonValue } from "@platform/schema/index.ts";
import type { CmsSyncMode } from "../contract/sync-mode.ts";
import { sqliteRecordBytes } from "../../../common/database/sqlite-record-size.ts";
import { categoryListsFromSchema } from "../entry/category-list.ts";
import { compileEntityLayout, entitySchema } from "../entry/entity-layout.ts";
import { treeEntryOrderIndexes } from "../entry/tree-order-index.ts";
import { parseFixedModuleSchema } from "../entry/fixed-config.ts";
import { compileModelFields, type ManifestField, type ModelFields } from "../entry/model-fields.ts";
import { compileFixedSchemas, moduleFieldDefinition } from "../entry/fixed-schema.ts";
import { canonicalOwnerTranslation } from "../field/owner-translation.ts";
import { cmsModuleKindHasPages } from "../contract/module-kind.ts";
import { createCmsModuleService } from "../module/service.ts";
import { CmsConflictError, CmsValidationError } from "../shared.ts";
import { cmsConfigFrom, cmsSiteFieldsConfigKey, cmsSiteOwnerId } from "../site/document.ts";
import { readSiteFields } from "../site/fields.ts";
import { addEntryFields } from "./add-entry-fields.ts";
import { commitSyncCleanup, finishSyncCleanup, type ThemeStructureResources } from "./cleanup.ts";
import type { ThemeInstallDefinition, ThemeInstallModule } from "./service.ts";

function quote(name: string) {
  return `"${name.replaceAll('"', '""')}"`;
}

function canonical(value: unknown) {
  return JSON.stringify(canonicalOwnerTranslation(value as JsonValue));
}

function fieldStructure(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const { description: _description, label: _label, fields, items, ...definition } = value as Record<string, unknown>;
  if (fields !== undefined) definition.fields = Array.isArray(fields) ? fields.map(fieldStructure) : fields;
  if (items !== undefined) definition.items = fieldStructure(items);
  return definition;
}

function planFields(owner: string, current: ModelFields, next: ModelFields, mode: CmsSyncMode) {
  const existing = new Map(current.fields.map(field => [field.key, field]));
  const incoming = new Map(next.fields.map(field => [field.key, field]));
  const added = next.fields.filter(field => !existing.has(field.key));
  if (mode === "replace") {
    for (const field of current.fields) {
      const target = incoming.get(field.key);
      if (target && canonical(fieldStructure(field.definition)) !== canonical(fieldStructure(target.definition))) {
        throw new CmsConflictError(`CMS field needs a data migration: ${owner}.${field.key}`);
      }
    }
  }
  return {
    fields: mode === "add" ? [...current.fields, ...added] : next.fields,
    added,
    removed: mode === "add" ? [] : current.fields.filter(field => !incoming.has(field.key)),
  };
}

function withoutFields(raw: string, keys: readonly string[]) {
  const fields = JSON.parse(raw) as Record<string, JsonValue>;
  for (const key of keys) delete fields[key];
  return fields;
}

export async function syncThemeStructure(
  database: Database,
  definition: ThemeInstallDefinition,
  modules: readonly ThemeInstallModule[],
  moduleInput: (module: ThemeInstallModule) => Record<string, unknown>,
  mode: CmsSyncMode,
  resources?: ThemeStructureResources,
) {
  await finishSyncCleanup(database, resources);
  const db = orm(database);
  const service = createCmsModuleService(database);
  const plans = [];
  for (const [index, desired] of compileFixedSchemas(modules).entries()) {
    const module = modules[index]!;
    const existing = await db.table("cms_modules").select("id", "fixed_schema_json", "properties_json", "revision")
      .where("key", module.key).first<{ id: string; fixed_schema_json: string; properties_json: string; revision: number }>();
    const stored = existing?.fixed_schema_json ?? "{}";
    const current = stored === "{}" ? { module: { fields: [] }, entry: { fields: [] } } : parseFixedModuleSchema(stored, module.key);
    const moduleFields = planFields(module.key, current.module, desired.module, mode);
    const entryFields = planFields(module.key, current.entry, desired.entry, mode);
    const schema = { key: module.key, module: { fields: moduleFields.fields }, entry: { fields: entryFields.fields } };
    let layout;
    try { layout = compileEntityLayout(schema); }
    catch (error) { throw new CmsValidationError((error as Error).message); }
    const metadata = stored !== "{}" && mode === "add" ? JSON.parse(stored) : {
      ...(module.listCreatedAt ? { listCreatedAt: module.listCreatedAt } : {}),
      ...(module.view ? { view: module.view } : {}),
      ...(module.categoryLists?.length ? { categoryLists: module.categoryLists } : {}),
    };
    const definitionJson = JSON.stringify({ ...metadata, ...moduleFieldDefinition(schema) });
    plans.push({ module, existing, stored, moduleFields, entryFields, layout, definitionJson, metadata });
  }
  await syncSiteFieldStructure(database, definition.site?.properties ?? [], mode, resources);
  for (const { module, existing, stored, moduleFields, entryFields, layout, definitionJson, metadata } of plans) {
    const row = existing ?? await service.create(undefined, moduleInput(module));
    const table = layout.table;
    const tableExists = await db.table("sqlite_master").selectRaw("1 as present")
      .whereRaw("type='table' and name=?", table).first();
    const treeOrder = metadata.view === "tree" ? metadata.listCreatedAt ?? "asc" : undefined;
    if (!tableExists) {
      await database.batch(entitySchema(layout, treeOrder).map(command => command.statement(database)));
    } else {
      await addEntryFields(database, table, entryFields.added);
      if (stored === "{}") {
        await database.batch(entitySchema(layout, treeOrder).slice(1).map(command => command.statement(database)));
      } else if (mode === "replace" && treeOrder) {
        for (const index of treeEntryOrderIndexes(module.key, treeOrder)) await index.statement(database).run();
      }
    }
    if (canonical(JSON.parse(stored)) === canonical(JSON.parse(definitionJson))) continue;
    const removedEntry = entryFields.removed.map(field => field.key);
    const removedModule = moduleFields.removed.map(field => field.key);
    const entryTranslation = entryFields.removed.some(field => field.locale);
    const moduleTranslation = moduleFields.removed.some(field => field.locale);
    const ownerEntries = `select id from ${quote(table)}`;
    const nextLists = new Map(categoryListsFromSchema(definitionJson).map(({ key, field }) => [key, field]));
    const retiredLists = categoryListsFromSchema(stored).filter(({ key, field }) => nextLists.get(key) !== field).map(({ key }) => key);
    const statements: DatabaseStatement[] = [
      db.table("cms_modules").where("id", row.id).where("revision", row.revision)
        .where("fixed_schema_json", stored).update({
        fixed_schema_json: definitionJson,
        revision: increment("revision", 1),
        entry_epoch: increment("entry_epoch", 1),
        ...(existing && removedModule.length ? { properties_json: JSON.stringify(withoutFields(existing.properties_json, removedModule)) } : {}),
        ...(moduleTranslation ? { translation_generation: increment("translation_generation", 1), translation_attempted_at: null } : {}),
      }).statement(),
      db.table().selectRaw("case when changes()=1 then 1 else json_extract('CMS schema changed', '$') end as valid").statement(),
    ];
    if (mode === "add" && stored === "{}" && cmsModuleKindHasPages(module.kind ?? "page") && module.sitemap === false) {
      statements.push(db.table("cms_seo_modules")
        .insertValues(["module_id", "include_in_sitemap", "product_snippet_check", "content_json"], "(?, 0, 1, null)", row.id)
        .onConflictRaw("(module_id) do nothing").statement());
    }
    const contains = "in (select value from json_each(?))";
    if (retiredLists.length) statements.push(db.table("cms_category_list_orders").deleteFrom()
      .whereRaw(`module_id=? and list_key ${contains}`, row.id, JSON.stringify(retiredLists)).statement());
    if (removedEntry.length) {
      const fields = JSON.stringify(removedEntry);
      statements.push(
        db.table("cms_index_search").deleteFrom().whereRaw(`owner_id in (${ownerEntries}) and field_key ${contains}`, fields).statement(),
        db.table("cms_index_references").deleteFrom().whereRaw(`owner_type='siteModuleEntry' and owner_id in (${ownerEntries}) and field_key ${contains}`, fields).statement(),
      );
    }
    if (removedModule.length) statements.push(db.table("cms_index_references").deleteFrom()
      .whereRaw(`owner_type='siteModule' and owner_id=? and field_key ${contains}`, row.id, JSON.stringify(removedModule)).statement());
    if (entryTranslation) statements.push(db.table(table).updateRaw("translation_generation=translation_generation+1,translation_attempted_at=null").statement());
    if (removedEntry.length || removedModule.length) {
      await commitSyncCleanup(database, { kind: "fields", moduleId: row.id, moduleKey: module.key, columns: entryFields.removed.map(field => field.column), entryTranslation, moduleTranslation }, statements, resources);
      await finishSyncCleanup(database, resources);
    } else {
      await database.batch(statements);
    }
  }
}

async function syncSiteFieldStructure(database: Database, properties: readonly ManifestField[], mode: CmsSyncMode, resources?: ThemeStructureResources) {
  const current = await readSiteFields(database);
  const next = compileModelFields("site", properties);
  const { fields, removed } = planFields("site", current?.snapshot.schema ?? { fields: [] }, next, mode);
  const schema = { fields };
  if (current && canonical(current.snapshot.schema) === canonical(schema)) return;
  const values = { ...current?.snapshot.fields };
  for (const field of removed) delete values[field.key];
  const snapshot = { version: 1 as const, schema, fields: values };
  const raw = JSON.stringify(snapshot);
  const revision = current?.revision ?? 0;
  if (sqliteRecordBytes(["00000000-0000-0000-0000-000000000000", cmsSiteFieldsConfigKey, raw, "json-row", "private", revision + 1, new Date().toISOString(), "theme-sync", new Date().toISOString(), "theme-sync", null, null]) > 2_000_000) {
    throw new CmsValidationError("CMS site fields row exceeds the D1 2,000,000-byte limit");
  }
  const plan = await cmsConfigFrom(database, resources?.cache).prepareSet(cmsSiteFieldsConfigKey, { value: snapshot, visibility: "private" }, "theme-sync", revision);
  const indexes = removed.length ? [orm(database).table("cms_index_references").deleteFrom()
    .whereRaw("owner_type='site' and owner_id=? and field_key in (select value from json_each(?))", cmsSiteOwnerId, JSON.stringify(removed.map(field => field.key))).statement()] : [];
  const statements = [...plan.statements, ...indexes];
  if (current || resources?.cache) {
    const results = await commitSyncCleanup(database, { kind: "site", translation: removed.some(field => field.locale) }, statements, resources);
    await plan.complete(results.slice(0, plan.statements.length));
    await finishSyncCleanup(database, resources);
  } else {
    await plan.complete((await database.batch(statements)).slice(0, plan.statements.length));
  }
}

export async function discardAbsentThemeModules(database: Database, modules: readonly { id: string; key: string; parentKey: string | null }[], resources?: ThemeStructureResources) {
  const pending = [...modules];
  while (pending.length) {
    const index = pending.findIndex(module => !pending.some(child => child !== module && child.parentKey === module.key));
    const module = index < 0 ? undefined : pending[index];
    if (!module) throw new CmsValidationError("CMS module parent cycle");
    pending.splice(index, 1);
    const db = orm(database);
    const table = `cms_entry_${module.key}`;
    const exists = await db.table("sqlite_master").selectRaw("1 as present").whereRaw("type='table' and name=?", table).first();
    const statements: DatabaseStatement[] = [db.table().selectRaw(
      "case when exists (select 1 from cms_modules where id=? and key=?) and not exists (select 1 from cms_pages where module_id=? and route_path='/') then 1 else json_extract('CMS module removal changed or would delete the home page', '$') end as valid",
      module.id, module.key, module.id,
    ).statement()];
    if (exists) {
      const ids = `select id from ${quote(table)}`;
      statements.push(
        db.table("cms_index_search").deleteFrom().whereRaw(`owner_id in (${ids})`).statement(),
        db.table("cms_index_references").deleteFrom().whereRaw(`(owner_type='siteModuleEntry' and owner_id in (${ids})) or (resource_type='module' and resource_id in (${ids}))`).statement(),
        db.table("cms_category_list_orders").deleteFrom().whereRaw(`category_entry_id in (${ids})`).statement(),
      );
    }
    statements.push(
      db.table("cms_index_references").where("owner_type", "siteModule").where("owner_id", module.id).delete().statement(),
      db.table("cms_pages").where("module_id", module.id).where("route_path", "<>", "/").delete().statement(),
      ...(module.key === module.parentKey ? [db.table("cms_modules").where("id", module.id).where("parent_key", module.key).update({ parent_key: null }).statement()] : []),
      db.table("cms_modules").where("id", module.id).delete().statement(),
    );
    await commitSyncCleanup(database, { kind: "module", moduleId: module.id, moduleKey: module.key }, statements, resources);
    await finishSyncCleanup(database, resources);
  }
}
