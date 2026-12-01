import { compileModelFields, type ManifestField } from "../entry/model-fields.ts";
import { ownFieldValue } from "../value/field-value.ts";
import type { Cache, Database } from "@platform/capability/contracts.ts";
import type { JsonValue } from "@platform/schema/index.ts";
import { cmsConfigFrom, cmsSiteFieldsConfigKey, cmsSiteOwnerId, siteTranslationGroup } from "./document.ts";
import { encodeFixedInput } from "../entry/fixed-input.ts";
import { decodeFixedValue } from "../entry/fixed-codec.ts";
import { validateFixedInputReferences } from "../entry/fixed-references.ts";
import { prepareFixedReferenceWrites } from "../entry/fixed-reference-index.ts";
import { prepareEntryReferenceGuards } from "../entry/reference-guards.ts";
import { fixedTranslationSource } from "../entry/fixed-translation.ts";
import { canonicalOwnerTranslation } from "../field/owner-translation.ts";
import { readCmsSiteLocales } from "./locales.ts";
import { requireOperationalSite } from "./lifecycle.ts";
import { CmsConflictError, CmsNotFoundError, CmsValidationError, integer } from "../shared.ts";
import { isStaleConfigError } from "../../../common/config/service.ts";
import { sqliteRecordBytes } from "../../../common/database/sqlite-record-size.ts";
import type { SiteFieldsSnapshot } from "./site-field-snapshot.ts";
import type { Translation } from "../../../common/translation/contracts.ts";
import { ownerTranslationKey } from "../field/owner-translation.ts";

export { cmsSiteFieldsConfigKey } from "./document.ts";

function object(value: unknown): value is Record<string, unknown> { return Boolean(value && typeof value === "object" && !Array.isArray(value)); }

export async function readSiteFields(database: Database, cache?: Cache): Promise<{ snapshot: SiteFieldsSnapshot; revision: number } | undefined> {
  const record = await cmsConfigFrom(database, cache).get(cmsSiteFieldsConfigKey);
  if (!record) return undefined;
  const value = record.value;
  if (!object(value) || Object.keys(value).length !== 3 || value.version !== 1 || !object(value.schema) || Object.keys(value.schema).length !== 1 || !Array.isArray(value.schema.fields) || !object(value.fields)) throw new Error("Invalid CMS site fields");
  const storedFields = value.schema.fields as unknown[];
  const definitions = storedFields.map((item) => object(item) && object(item.definition) ? item.definition : null);
  if (definitions.some((item) => !item || typeof item.key !== "string" || typeof item.type !== "string")) throw new Error("Invalid CMS site field definitions");
  const schema = compileModelFields("site", definitions as unknown as ManifestField[]);
  if (schema.fields.length !== storedFields.length || schema.fields.some((field, index) => {
    const saved = storedFields[index];
    return !object(saved) || Object.keys(saved).length !== Object.keys(field).length || saved.column !== field.column || saved.key !== field.key || saved.type !== field.type || saved.storage !== field.storage || saved.many !== field.many || saved.locale !== field.locale || saved.reference !== field.reference;
  })) throw new Error("Invalid CMS site field schema");
  const fields = value.fields as Record<string, JsonValue>;
  encodeFixedInput(schema, fields);
  return { snapshot: { version: 1, schema, fields }, revision: record.version };
}

export async function saveSiteFields(database: Database, input: Readonly<{ expectedRevision: number; values: Readonly<Record<string, unknown>> }>, cache?: Cache) {
  const expected = integer(input.expectedRevision, "expectedRevision", 1);
  await requireOperationalSite(database);
  const current = await readSiteFields(database, cache);
  if (!current) throw new CmsNotFoundError("CMS site fields not found");
  if (current.revision !== expected) throw new CmsConflictError("CMS site fields revision conflict");
  const { snapshot } = current;
  const site = await readCmsSiteLocales(database, undefined, cache);
  if (!site) throw new CmsNotFoundError("CMS site not found");
  const encoded = encodeFixedInput(snapshot.schema, input.values, { current: snapshot.fields });
  const references = await validateFixedInputReferences(database, cmsSiteOwnerId, snapshot.schema, input.values);
  const definitions = new Map(snapshot.schema.fields.map((field) => [field.key, field]));
  const changed = Object.fromEntries(Object.entries(encoded).map(([key, value]) => [key, decodeFixedValue(definitions.get(key)!, value)]));
  const fields = { ...snapshot.fields, ...changed };
  const translationSource = fixedTranslationSource(snapshot.schema, fields);
  const translationChanged = JSON.stringify(fixedTranslationSource(snapshot.schema, snapshot.fields)) !== JSON.stringify(translationSource);
  const projectionChanged = snapshot.schema.fields.some((field) => field.locale && Object.hasOwn(changed, field.key)
    && JSON.stringify(canonicalOwnerTranslation(ownFieldValue(snapshot.fields, field.key) ?? null)) !== JSON.stringify(canonicalOwnerTranslation(fields[field.key] ?? null)));
  const next: SiteFieldsSnapshot = { ...snapshot, fields };
  const raw = JSON.stringify(next);
  if (sqliteRecordBytes(["00000000-0000-4000-8000-000000000000", cmsSiteFieldsConfigKey, raw, "json-row", "private", expected + 1, new Date().toISOString(), "admin", new Date().toISOString(), "admin", null, null]) > 2_000_000) throw new CmsValidationError("CMS site fields row exceeds the D1 2,000,000-byte limit");
  const sourceLocale = site.defaultLocale.toLowerCase();
  const config = cmsConfigFrom(database, cache);
  const plan = await config.prepareSet(cmsSiteFieldsConfigKey, { value: next, visibility: "private" }, "admin", expected);
  const guards = await prepareEntryReferenceGuards(database, references);
  const indexes = prepareFixedReferenceWrites(database, { ownerType: "site", ownerId: cmsSiteOwnerId, fields: Object.keys(encoded), locale: sourceLocale, sourceLocale, invalidateTranslations: projectionChanged, references });
  try {
    const result = await database.batch([...guards, ...plan.statements, ...indexes]);
    const saved = await plan.complete(result.slice(guards.length, guards.length + plan.statements.length));
    return { revision: saved.version, translationChanged, projectionChanged, translationSource };
  } catch (error) {
    if (isStaleConfigError(error)) throw new CmsConflictError("CMS site fields revision conflict");
    throw error;
  }
}

export async function syncSiteFieldsTranslation(database: Database, translation: Translation, cache?: Cache, retryClear = false) {
  const current = await readSiteFields(database, cache);
  if (!current) return { synced: false };
  const { snapshot } = current;
  const source = fixedTranslationSource(snapshot.schema, snapshot.fields);
  const key = ownerTranslationKey("site", cmsSiteOwnerId);
  const before = await translation.readSource(key);
  if (!Object.keys(source).length) {
    const needsClear = Boolean(before || retryClear);
    if (needsClear) await translation.clear({ key });
    return { synced: needsClear };
  }
  const canonical = (value: JsonValue) => JSON.stringify(canonicalOwnerTranslation(value));
  const sourceAlreadyCurrent = Boolean(before && canonical(before.source) === canonical(source));
  if (!sourceAlreadyCurrent) await translation.submit(siteTranslationGroup, key, source, undefined, { context: "CMS site content fields" });
  return { synced: !sourceAlreadyCurrent };
}
