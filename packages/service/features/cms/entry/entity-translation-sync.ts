import { unionAll } from "@platform/database/clauses.ts";
import { fromExpression } from "@platform/database/clauses.ts";
import { orm } from "@platform/database/builder.ts";
import type { Cache, Database, DatabaseStatement } from "@platform/capability/contracts.ts";
import { maxCompoundSelectTerms, maxEntityReadBatchStatements } from "../../../common/database/limits.ts";
import type { JsonValue } from "@platform/schema/index.ts";
import type { Translation } from "../../../common/translation/contracts.ts";
import { translationRecordMatchesSource, translationSourceHeadFromDetail } from "../../../common/translation/service.ts";
import { canonicalOwnerTranslation, ownerTranslationKey } from "../field/owner-translation.ts";
import { cmsSiteOwnerId } from "../site/document.ts";
import { readCmsSiteLocales } from "../site/locales.ts";
import { submitSiteSource } from "../translation-submit.ts";
import { decodeEntityFields } from "./entity-values.ts";
import { parseEntityLayout } from "./entity-layout.ts";
import { fixedTranslationColumns, fixedTranslationSource } from "./fixed-translation.ts";
import { projectFixedSearchFields } from "./fixed-search.ts";
import { findEntityEntries, listEntityTables } from "./entity-lookup.ts";
import { validateFixedInputReferences } from "./fixed-references.ts";
import { prepareFixedReferenceWrites } from "./fixed-reference-index.ts";
import { decodeFixedValue } from "./fixed-codec.ts";
import { prepareEntryReferenceGuards } from "./reference-guards.ts";
import { refreshEntryRecord } from "../page/record-cache.ts";

function identifier(value: string) { return `"${value.replaceAll('"', '""')}"`; }
function same(a: JsonValue, b: JsonValue) { return JSON.stringify(canonicalOwnerTranslation(a)) === JSON.stringify(canonicalOwnerTranslation(b)); }
function document(value: unknown): value is Record<string, JsonValue> { return !!value && typeof value === "object" && !Array.isArray(value); }

export async function reopenSettledEntityTranslation(database: Database, moduleKey: string, entryId: string) {
  const db = orm(database);
  await db
    .table(fromExpression(identifier(`cms_entry_${moduleKey}`)))
    .updateRaw("translation_generation=translation_generation+1,translation_attempted_at=null")
    .whereRaw("id=? and translation_generation=translation_applied")
    .statement(entryId)
    .run();
}

export async function syncEntityEntryTranslation(database: Database, translation: Translation, moduleKey: string, entryId: string) {
  const table = identifier(`cms_entry_${moduleKey}`);
  const snapshot = `from ${table} e join cms_modules m on m.id=e.module_id where e.id=? and m.key=?`;
  const db = orm(database);
  const entry = (columns: string) => db.table("cms_entry_" + moduleKey).as("e")
    .selectRaw(columns).joinRaw("join cms_modules m on m.id=e.module_id").whereRaw("e.id=? and m.key=?", entryId, moduleKey);
  const row = await entry("e.*,m.fixed_schema_json").first<Record<string, unknown> & { fixed_schema_json: string; revision: number; translation_generation: number; translation_applied: number }>();
  if (!row || Number(row.translation_generation) === Number(row.translation_applied)) return { synced: false, retry: false };
  const layout = parseEntityLayout(row.fixed_schema_json, moduleKey);
  const schema = layout.schema;
  const generation = Number(row.translation_generation), revision = Number(row.revision);
  const requeueIfSettled = () => reopenSettledEntityTranslation(database, moduleKey, entryId);
  const site = await readCmsSiteLocales(database);
  if (!site) throw new Error("CMS site is required for translation synchronization");
  const values = decodeEntityFields(layout, row);
  const key = ownerTranslationKey("siteModuleEntry", entryId);
  const source = fixedTranslationSource(schema, values);
  try {
    if (!Object.keys(source).length) {
      await translation.clear({ key });
    } else {
      const existing = await translation.readSource(key);
      if (!existing || !same(existing.source, source)) {
        await submitSiteSource(database, translation, cmsSiteOwnerId, key, source, "CMS entry content fields");
      }
    }
  } catch (error) {
    await requeueIfSettled();
    throw error;
  }
  const activeSource = Object.keys(source).length ? await translation.readSource(key) : undefined;
  if (Object.keys(source).length && (!activeSource || !same(activeSource.source, source))) {
    await requeueIfSettled();
    return { synced: false, retry: true };
  }
  const defaultLocale = site.defaultLocale.toLowerCase();
  const allowed = new Set(site.supportedLocales.map((locale) => locale.toLowerCase()));
  const search: Array<{ locale: string; fieldKey: string; searchText: string }> = [];
  const references: Array<{ locale: string; fields: string[]; items: Awaited<ReturnType<typeof validateFixedInputReferences>> }> = [];
  const definitions = new Map(schema.fields.map((field) => [field.key, field]));
  const head = activeSource && await translationSourceHeadFromDetail(activeSource);
  if (head) for (let page = 1; ; page += 1) {
    const records = await translation.list({ key, page, pageSize: 100 });
    for (const record of records.items) {
      if (!translationRecordMatchesSource(record, head) || record.locale === defaultLocale || !allowed.has(record.locale) || !document(record.value)) continue;
      const columns = fixedTranslationColumns(schema, values, record.value);
      search.push(...projectFixedSearchFields(schema, "siteModuleEntry", columns, record.locale, { translated: true }));
      const decoded = Object.fromEntries(Object.entries(columns).map(([fieldKey, value]) => [fieldKey, decodeFixedValue(definitions.get(fieldKey)!, value)]));
      references.push({ locale: record.locale, fields: Object.keys(columns), items: await validateFixedInputReferences(database, cmsSiteOwnerId, schema, decoded) });
    }
    if (records.items.length < 100) break;
  }
  const statements: DatabaseStatement[] = [
    db.table().selectRaw(`1 * (case when exists (select 1 ${snapshot} and e.revision=? and e.translation_generation=? and e.translation_applied<>e.translation_generation and m.fixed_schema_json=?) then 1 else json_extract('invalid entity translation state', '$') end) as valid`).statement(entryId, moduleKey, revision, generation, row.fixed_schema_json),
    db
      .table("cms_index_search")
      .where("owner_id", entryId)
      .where("locale", "<>", defaultLocale)
      .delete()
      .statement(),
    db
      .table("cms_index_references")
      .where("owner_type", "siteModuleEntry")
      .where("owner_id", entryId)
      .where("locale", "<>", defaultLocale)
      .delete()
      .statement(),
  ];
  statements.unshift(...await prepareEntryReferenceGuards(database, references.flatMap((item) => item.items)));
  for (const item of references) statements.push(...prepareFixedReferenceWrites(database, { ownerType: "siteModuleEntry", ownerId: entryId, fields: item.fields, locale: item.locale, sourceLocale: defaultLocale, references: item.items, replaceExisting: false }));
  for (let offset = 0; offset < search.length; offset += 25) {
    const chunk = search.slice(offset, offset + 25);
    const db = orm(database);
    statements.push(db
      .table("cms_index_search")
      .insertValues(
        ["owner_id", "locale", "field_key", "position", "search_text"],
        chunk.map(() => "(?,?,?,0,?)").join(","),
      )
      .statement(...chunk.flatMap((item) => [entryId, item.locale, item.fieldKey, item.searchText])));
  }
  statements.push(db
    .table(fromExpression(table))
    .updateRaw("translation_applied=?")
    .whereRaw("id=? and revision=? and translation_generation=?")
    .statement(generation, entryId, revision, generation));
  try { await database.batch(statements); }
  catch (error) {
    const db = orm(database);
    const latest = await entry("e.revision,e.translation_generation,e.translation_applied,m.fixed_schema_json").first<{ fixed_schema_json: string; revision: number; translation_generation: number; translation_applied: number }>();
    if (!latest) return { synced: false, retry: false };
    if (latest.fixed_schema_json !== row.fixed_schema_json || Number(latest.revision) !== revision || Number(latest.translation_generation) !== generation || Number(latest.translation_applied) === generation) {
      await requeueIfSettled();
      return { synced: false, retry: true };
    }
    throw error;
  }
  return { synced: true, retry: false };
}

export async function markEntityTranslationDirty(database: Database, entryId: string) {
  const location = (await findEntityEntries(database, [entryId])).get(entryId);
  if (!location) return undefined;
  const table = identifier(`cms_entry_${location.moduleKey}`);
  const db = orm(database);
  const written = await db
    .table(fromExpression(table))
    .updateRaw("translation_generation=translation_generation+1,translation_attempted_at=null")
    .whereRaw("id=?")
    .statement(entryId)
    .run();
  return written.rowsWritten ? location : undefined;
}

export async function reconcileEntityTranslations(database: Database, translation: Translation, limit = 4, cache?: Cache) {
  if (!Number.isSafeInteger(limit) || limit < 1) throw new Error("Invalid CMS translation reconciliation limit");
  const selected = await listEntityTables(database);
  const byId = new Map(selected.map((module) => [module.id, module]));
  const pending: Array<{ id: string; module_id: string; owner_key: string; translation_generation: number; translation_attempted_at: string | null }> = [];
  const statements = [];
  for (let offset = 0; offset < selected.length; offset += maxCompoundSelectTerms) {
    const chunk = selected.slice(offset, offset + maxCompoundSelectTerms);
    const branches = chunk.map(module => orm(database)
      .table(module.table)
      .selectRaw(
        "id,module_id,? as owner_key,translation_generation,translation_attempted_at",
        module.key,
      )
      .whereRaw("translation_generation<>translation_applied"));
    statements.push(unionAll(branches).orderByRaw("translation_attempted_at,id").limitRaw("?",limit).statement());
  }
  for (let offset = 0; offset < statements.length; offset += maxEntityReadBatchStatements) {
    const results = await database.batch(statements.slice(offset, offset + maxEntityReadBatchStatements));
    pending.push(...results.flatMap((result) => result.results ?? []) as typeof pending);
  }
  pending.sort((a, b) => (a.translation_attempted_at ?? "").localeCompare(b.translation_attempted_at ?? "") || a.id.localeCompare(b.id));
  let processed = 0, failed = 0;
  for (const row of pending.slice(0, limit)) {
    const module = byId.get(row.module_id);
    if (!module || module.key !== row.owner_key) { failed += 1; continue; }
    try {
      const db = orm(database);
      const marked = await db
        .table(fromExpression(identifier(module.table)))
        .updateRaw("translation_attempted_at=?")
        .whereRaw("id=? and translation_generation=? and translation_applied<>translation_generation")
        .statement(new Date().toISOString(), row.id, row.translation_generation)
        .run();
      if (!marked.rowsWritten) continue;
      const result = await syncEntityEntryTranslation(database, translation, module.key, row.id);
      if (result.synced) processed += 1;
      if (cache) await refreshEntryRecord(database, cache, row.id);
    } catch {
      failed += 1;
      await reopenSettledEntityTranslation(database, module.key, row.id);
    }
  }
  return { processed, failed };
}
