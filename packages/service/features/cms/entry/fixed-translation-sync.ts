import { orm } from "@platform/database/builder.ts";
import { expr, increment } from "@platform/database/expression.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { JsonValue } from "@platform/schema/index.ts";
import type { Translation } from "../../../common/translation/contracts.ts";
import { translationRecordMatchesSource, translationSourceHeadFromDetail } from "../../../common/translation/service.ts";
import { canonicalOwnerTranslation, ownerTranslationKey } from "../field/owner-translation.ts";
import { cmsSiteOwnerId } from "../site/document.ts";
import { readCmsSiteLocales } from "../site/locales.ts";
import { submitSiteSource } from "../translation-submit.ts";
import { decodeFixedValue } from "./fixed-codec.ts";
import { parseModelFields } from "./fixed-config.ts";
import { prepareFixedReferenceWrites } from "./fixed-reference-index.ts";
import { prepareEntryReferenceGuards } from "./reference-guards.ts";
import { validateFixedInputReferences } from "./fixed-references.ts";
import { fixedTranslationColumns, fixedTranslationSource } from "./fixed-translation.ts";
import { readModuleFields } from "../module/fixed-fields.ts";
function same(a: JsonValue, b: JsonValue) { return JSON.stringify(canonicalOwnerTranslation(a)) === JSON.stringify(canonicalOwnerTranslation(b)); }
function document(value: unknown): value is Record<string, JsonValue> { return !!value && typeof value === "object" && !Array.isArray(value); }

export async function syncFixedModuleTranslation(database: Database, translation: Translation, moduleId: string) {
  const db = orm(database);
  const module = await db.table("cms_modules").where("id", moduleId).first<
    Record<string, unknown> & {
      key: string;
      revision: number;
      fixed_schema_json: string;
      translation_generation: number;
      translation_applied: number;
    }
  >();
  if (!module || Number(module.translation_generation) === Number(module.translation_applied)) return { synced: false, retry: false };
  const generation = Number(module.translation_generation);
  try {
    const schema = module.fixed_schema_json && module.fixed_schema_json !== "{}" ? parseModelFields(module.fixed_schema_json, module.key, "module") : undefined;
    const site = await readCmsSiteLocales(database);
    if (!schema || !site) throw new Error("CMS model and site are required for translation synchronization");
    const current = await readModuleFields(database, moduleId);
    const key = ownerTranslationKey("siteModule", moduleId);
    const source = fixedTranslationSource(schema, current);
    if (!Object.keys(source).length) {
      await translation.clear({ key });
    } else {
      const existing = await translation.readSource(key);
      if (!existing || !same(existing.source, source)) {
        await submitSiteSource(database, translation, cmsSiteOwnerId, key, source, "CMS module content fields");
      }
    }
    const activeSource = Object.keys(source).length ? await translation.readSource(key) : undefined;
    if (Object.keys(source).length && (!activeSource || !same(activeSource.source, source))) {
      await markModuleTranslationDirty(database, moduleId);
      return { synced: false, retry: true };
    }
    const allowed = new Set(site.supportedLocales.map((locale) => locale.toLowerCase()));
    const defaultLocale = site.defaultLocale.toLowerCase();
    const refs: Array<{ locale: string; fields: string[]; references: Awaited<ReturnType<typeof validateFixedInputReferences>> }> = [];
    const definitions = new Map(schema.fields.map((field) => [field.key, field]));
    const head = activeSource && await translationSourceHeadFromDetail(activeSource);
    if (head) {
      for (let page = 1; ; page += 1) {
        const records = await translation.list({ key, page, pageSize: 100 });
        for (const record of records.items) {
          if (!translationRecordMatchesSource(record, head) || record.locale === defaultLocale || !allowed.has(record.locale) || !document(record.value)) continue;
          const columns = fixedTranslationColumns(schema, current, record.value);
          const decoded = Object.fromEntries(Object.entries(columns).map(([fieldKey, value]) => [fieldKey, decodeFixedValue(definitions.get(fieldKey)!, value)]));
          refs.push({ locale: record.locale, fields: Object.keys(columns), references: await validateFixedInputReferences(database, cmsSiteOwnerId, schema, decoded) });
        }
        if (records.items.length < 100) break;
      }
    }
    const db = orm(database);
    const guard = db.table().selectRaw("1 * (case when exists (select 1 from cms_modules where id=? and revision=? and fixed_schema_json=? and translation_generation=? and translation_applied<>translation_generation) then 1 else json_extract('invalid' || coalesce((select max(id) from cms_modules), ''), '$') end) as valid", moduleId, module.revision, module.fixed_schema_json, generation).statement();
    const statements = [guard,
      db
        .table("cms_index_references")
        .where("owner_type", "siteModule")
        .where("owner_id", moduleId)
        .where("locale", "<>", defaultLocale)
        .delete()
        .statement(),
    ];
    statements.unshift(...await prepareEntryReferenceGuards(database, refs.flatMap((item) => item.references)));
    for (const item of refs) statements.push(...prepareFixedReferenceWrites(database, { ownerType: "siteModule", ownerId: moduleId, fields: item.fields, locale: item.locale, sourceLocale: defaultLocale, references: item.references, replaceExisting: false }));
    statements.push(db
      .table("cms_modules")
      .where("id", moduleId)
      .where("revision", module.revision)
      .where("translation_generation", generation)
      .update({ translation_applied: generation })
      .statement());
    try {
      await database.batch(statements);
    } catch (error) {
      const db = orm(database);
      const latest = await db
        .table("cms_modules")
        .select("revision", "fixed_schema_json", "translation_generation", "translation_applied")
        .where("id", moduleId)
        .first<{
          revision: number;
          fixed_schema_json: string;
          translation_generation: number;
          translation_applied: number;
        }>();
      if (!latest) { await translation.clear({ key }); return { synced: false, retry: false }; }
      if (Number(latest.revision) !== Number(module.revision) || latest.fixed_schema_json !== module.fixed_schema_json || Number(latest.translation_generation) !== generation || Number(latest.translation_applied) === generation) {
        await markModuleTranslationDirty(database, moduleId);
        return { synced: false, retry: true };
      }
      throw error;
    }
    return { synced: true, retry: false };
  } catch (error) {
    await markModuleTranslationDirty(database, moduleId);
    throw error;
  }
}

export async function markModuleTranslationDirty(database: Database, moduleId: string, options?: { settledOnly: boolean }) {
  const db = orm(database);
  const module = db
    .table("cms_modules")
    .where("id", moduleId)
    .where("fixed_schema_json", "<>", "{}");
  const target = options?.settledOnly
    ? module.where(expr.eq(expr.col("translation_generation"), expr.col("translation_applied")))
    : module;
  const updated = await target
    .update({
      translation_generation: increment("translation_generation", 1),
      translation_attempted_at: null,
    })
    .run();
  return Boolean(updated.rowsWritten);
}

export async function reconcileFixedTranslations(database: Database, translation: Translation, limit = 20) {
  const db = orm(database);
  const modules = await db
    .table("cms_modules")
    .project(expr.col("id"), expr.col("translation_generation"))
    .where(
      expr.all(
        expr.ne(expr.col("fixed_schema_json"), "{}"),
        expr.ne(expr.col("translation_generation"), expr.col("translation_applied")),
      ),
    )
    .orderBy("translation_attempted_at")
    .orderBy("id")
    .limit(limit)
    .getResult<{ id: string; translation_generation: number }>();
  let processed = 0, failed = 0;
  for (const module of modules.results) {
    try {
      const db = orm(database);
      const marked = await db
        .table("cms_modules")
        .where(
          expr.all(
            expr.eq(expr.col("id"), module.id),
            expr.eq(expr.col("translation_generation"), module.translation_generation),
            expr.ne(expr.col("translation_applied"), expr.col("translation_generation")),
          ),
        )
        .update({ translation_attempted_at: new Date().toISOString() })
        .run();
      if (!marked.rowsWritten) continue;
      const result = await syncFixedModuleTranslation(database, translation, module.id);
      if (result.synced) processed += 1;
      if (result.retry) await db
        .table("cms_modules")
        .where(
          expr.all(
            expr.eq(expr.col("id"), module.id),
            expr.ne(expr.col("translation_generation"), expr.col("translation_applied")),
          ),
        )
        .update({ translation_attempted_at: new Date().toISOString() })
        .run();
    } catch {
      failed += 1;
      const db = orm(database);
      await db
        .table("cms_modules")
        .where(
          expr.all(
            expr.eq(expr.col("id"), module.id),
            expr.ne(expr.col("translation_generation"), expr.col("translation_applied")),
          ),
        )
        .update({ translation_attempted_at: new Date().toISOString() })
        .run();
    }
  }
  return { processed, failed };
}
