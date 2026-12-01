import { orm } from "@platform/database/builder.ts";
import { increment } from "@platform/database/expression.ts";
import { ownFieldValue } from "../value/field-value.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { JsonValue } from "@platform/schema/index.ts";
import { CmsConflictError, CmsNotFoundError, CmsValidationError, integer, uuid } from "../shared.ts";
import { canonicalOwnerTranslation } from "../field/owner-translation.ts";
import { cmsSiteOwnerId } from "../site/document.ts";
import { requireOperationalSite } from "../site/lifecycle.ts";
import { readCmsSiteLocales } from "../site/locales.ts";
import { decodeFixedValue } from "../entry/fixed-codec.ts";
import { parseModelFields } from "../entry/fixed-config.ts";
import { encodeFixedInput } from "../entry/fixed-input.ts";
import { prepareFixedReferenceWrites } from "../entry/fixed-reference-index.ts";
import { validateFixedInputReferences } from "../entry/fixed-references.ts";
import { fixedTranslationSource } from "../entry/fixed-translation.ts";
import { sqliteRecordBytes } from "../../../common/database/sqlite-record-size.ts";
import { prepareEntryReferenceGuards } from "../entry/reference-guards.ts";

function record(value: unknown): value is Record<string, JsonValue> { return !!value && typeof value === "object" && !Array.isArray(value); }

export async function readModuleFields(database: Database, moduleId: string): Promise<Record<string, JsonValue>> {
  const db = orm(database);
  const row = await db
    .table("cms_modules")
    .select("properties_json")
    .where("id", moduleId)
    .first<{ properties_json: string }>();
  return row ? parseModuleProperties(row.properties_json) : {};
}

function parseModuleProperties(raw: string): Record<string, JsonValue> {
  let fields: unknown;
  try { fields = JSON.parse(raw); } catch { throw new Error("Invalid CMS module fields"); }
  if (!record(fields)) throw new Error("Invalid CMS module fields");
  return fields;
}

export async function saveFixedModuleValues(database: Database, input: Readonly<{
  moduleId: string;
  expectedRevision: number;
  values: Readonly<Record<string, unknown>>;
}>) {
  const moduleId = uuid(input.moduleId, "moduleId");
  const expectedRevision = integer(input.expectedRevision, "expectedRevision", 1);
  await requireOperationalSite(database);
  const db = orm(database);
  const module = await db.table("cms_modules").where("id", moduleId).first<
    Record<string, unknown> & {
      key: string;
      revision: number;
      fixed_schema_json: string;
      properties_json: string;
    }
  >();
  if (!module) throw new CmsNotFoundError("CMS module not found");
  if (Number(module.revision) !== expectedRevision) throw new CmsConflictError("CMS module revision conflict");
  const schema = module.fixed_schema_json && module.fixed_schema_json !== "{}" ? parseModelFields(module.fixed_schema_json, module.key, "module") : undefined;
  const site = await readCmsSiteLocales(database);
  if (!schema) throw new CmsValidationError("CMS module schema is missing");
  if (!site) throw new CmsNotFoundError("CMS site not found");
  const current = parseModuleProperties(module.properties_json);
  const encoded = encodeFixedInput(schema, input.values, { current });
  const references = await validateFixedInputReferences(database, cmsSiteOwnerId, schema, input.values);
  const definitions = new Map(schema.fields.map((field) => [field.key, field]));
  const changed = Object.fromEntries(Object.entries(encoded).map(([key, value]) => [key, decodeFixedValue(definitions.get(key)!, value)]));
  const next = { ...current, ...changed };
  const source = fixedTranslationSource(schema, next);
  const translationChanged = JSON.stringify(fixedTranslationSource(schema, current)) !== JSON.stringify(source);
  const projectionChanged = schema.fields.some((field) => field.locale && Object.hasOwn(changed, field.key)
    && JSON.stringify(canonicalOwnerTranslation(ownFieldValue(current, field.key) ?? null)) !== JSON.stringify(canonicalOwnerTranslation(next[field.key] ?? null)));
  const raw = JSON.stringify(next);
  if (sqliteRecordBytes(Object.values({ ...module, properties_json: raw, revision: expectedRevision + 1 })) > 2_000_000) throw new CmsValidationError("CMS module fields row exceeds the D1 2,000,000-byte limit");
  const sourceLocale = site.defaultLocale.toLowerCase();
  const guard = db.table().selectRaw("1 * (case when exists (select 1 from cms_modules where id=? and revision=? and fixed_schema_json=?) then 1 else json_extract('invalid' || coalesce((select max(id) from cms_modules), ''), '$') end) as valid", moduleId, expectedRevision, module.fixed_schema_json).statement();
  const update = db
    .table("cms_modules")
    .where("id", moduleId)
    .where("revision", expectedRevision)
    .update({
      properties_json: raw,
      revision: increment("revision", 1),
      updated_at: new Date().toISOString(),
    })
    .statement();
  const referenceStatements = prepareFixedReferenceWrites(database, { ownerType: "siteModule", ownerId: moduleId, fields: Object.keys(encoded), locale: sourceLocale, sourceLocale, invalidateTranslations: projectionChanged, references });
  const referenceGuards = await prepareEntryReferenceGuards(database, references);
  const pending = projectionChanged ? [db
    .table("cms_modules")
    .where("id", moduleId)
    .update({
      translation_generation: increment("translation_generation", 1),
      translation_attempted_at: null,
    })
    .statement()] : [];
  try {
    await database.batch([guard, ...referenceGuards, update, ...referenceStatements, ...pending]);
  } catch (error) {
    const db = orm(database);
    const latest = await db
      .table("cms_modules")
      .select("revision", "fixed_schema_json")
      .where("id", moduleId)
      .first<{ revision: number; fixed_schema_json: string }>();
    if (!latest || Number(latest.revision) !== expectedRevision) throw new CmsConflictError("CMS module revision conflict");
    if (latest.fixed_schema_json !== module.fixed_schema_json) throw new CmsConflictError("CMS module schema changed concurrently");
    throw error;
  }
  return { revision: expectedRevision + 1, translationChanged, projectionChanged, translationSource: source };
}
