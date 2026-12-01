import { fromExpression } from "@platform/database/clauses.ts";
import { orm } from "@platform/database/builder.ts";
import { increment } from "@platform/database/expression.ts";
import { markEntryLists } from "./list-cache.ts";
import { ownFieldValue } from "../value/field-value.ts";
import { cmsSiteOwnerId } from "../site/document.ts";
import { fixedTranslationSource } from "./fixed-translation.ts";
import type { Database } from "@platform/capability/contracts.ts";
import { sqliteRecordBytes } from "../../../common/database/sqlite-record-size.ts";
import { CmsConflictError, CmsNotFoundError, CmsValidationError } from "../shared.ts";
import { canonicalOwnerTranslation } from "../field/owner-translation.ts";
import type { JsonValue } from "@platform/schema/index.ts";
import { decodeEntityValue, encodeEntityValue } from "./entity-codec.ts";
import { encodeFixedInput } from "./fixed-input.ts";
import { entryDefinitionsMatchSql, type EntityLayout } from "./entity-layout.ts";
import type { ModelFields } from "./model-fields.ts";
import { projectFixedSearchFields } from "./fixed-search.ts";
import { fixedTablesExist } from "./fixed-tables.ts";
import { validateFixedInputReferences } from "./fixed-references.ts";
import { prepareFixedReferenceWrites } from "./fixed-reference-index.ts";
import { prepareEntryReferenceGuards } from "./reference-guards.ts";

function identifier(value: string) { return `"${value.replaceAll('"', '""')}"`; }
export function decodeEntityFields(layout: EntityLayout, row: Readonly<Record<string, unknown>>, fieldKeys?: readonly string[]) {
  const requested = fieldKeys ? new Set(fieldKeys) : undefined;
  return Object.fromEntries(layout.fields.flatMap(({ field, column }) => {
    if (requested && !requested.has(field.key)) return [];
    const raw = row[column];
    return raw === undefined || raw === null ? [] : [[field.key, decodeEntityValue(field, raw)]];
  }));
}

export async function readEntityFields(database: Database, layout: EntityLayout, ids: readonly string[], fieldKeys?: readonly string[]) {
  const items = new Map<string, Record<string, unknown>>();
  const sourceReady = new Map<string, boolean>();
  if (!ids.length || !await fixedTablesExist(database, [layout.table])) return { items, sourceReady };
  const requested = fieldKeys ? new Set(fieldKeys) : undefined;
  const columns = ["id", "translation_generation", "translation_applied",
    ...layout.fields.filter(({ field }) => !requested || requested.has(field.key)).map(({ column }) => column)];
  const unique = [...new Set(ids)];
  for (let offset = 0; offset < unique.length; offset += 100) {
    const chunk = unique.slice(offset, offset + 100);
    const db = orm(database);
    const rows = await db
      .table(layout.table)
      .select(...columns)
      .whereIn("id", chunk)
      .getResult<Record<string, unknown>>();
    for (const row of rows.results) {
      const id = String(row.id);
      items.set(id, decodeEntityFields(layout, row, fieldKeys));
      sourceReady.set(id, row.translation_generation != null && row.translation_generation === row.translation_applied);
    }
  }
  return { items, sourceReady };
}

export async function writeEntityFields(database: Database, schema: ModelFields, layout: EntityLayout, input: Readonly<{
  entryId: string; expectedRevision: number; values: Readonly<Record<string, unknown>>; sourceLocale: string;
}>) {
  const table = identifier(layout.table);
  const db = orm(database);
  const row = await db.table(layout.table).where("id", input.entryId).first<Record<string, unknown>>();
  if (!row) throw new CmsNotFoundError("CMS entry not found");
  if (Number(row.revision) !== input.expectedRevision) throw new CmsConflictError("CMS entry revision conflict");
  const current = decodeEntityFields(layout, row);
  const encoded = encodeFixedInput(schema, input.values, { current, encode: encodeEntityValue });
  const changes: Array<{ column: string; value: string | number | null }> = [];
  for (const { field, column } of layout.fields) {
    if (!Object.hasOwn(encoded, field.key)) continue;
    const value = encoded[field.key] ?? null;
    changes.push({ column, value });
  }
  const updatedAt = new Date().toISOString();
  const projectionChanged = schema.fields.some((field) => field.locale && Object.hasOwn(input.values, field.key)
    && JSON.stringify(canonicalOwnerTranslation((ownFieldValue(current, field.key) ?? null) as JsonValue)) !== JSON.stringify(canonicalOwnerTranslation((input.values[field.key] ?? null) as JsonValue)));
  const translationSource = fixedTranslationSource(schema, { ...current, ...input.values });
  const translationChanged = projectionChanged && JSON.stringify(fixedTranslationSource(schema, current)) !== JSON.stringify(translationSource);
  const generation = Number(row.translation_generation ?? 0) + (projectionChanged ? 1 : 0);
  const full = { ...row, ...Object.fromEntries(changes.map((item) => [item.column, item.value])), revision: input.expectedRevision + 1, updated_at: updatedAt, translation_generation: generation };
  if (sqliteRecordBytes(Object.values(full)) > 2_000_000) throw new CmsValidationError("CMS entry row exceeds the D1 2,000,000-byte limit");
  const locale = input.sourceLocale.trim().toLowerCase();
  if (!locale) throw new CmsValidationError("CMS source locale is required");
  const statements = [
    db.table().selectRaw(`1 * (case when exists (select 1 from ${table} where id=? and revision=? and module_id=?) and exists (select 1 from cms_modules where id=? and ${entryDefinitionsMatchSql}) then 1 else json_extract('invalid' || coalesce((select max(id) from ${table}), ''), '$') end) as valid`).statement(input.entryId, input.expectedRevision, row.module_id, row.module_id, JSON.stringify(schema.fields.map(field => field.definition))),
    db
      .table(fromExpression(table))
      .updateRaw(
        `${changes.map((item) => `${identifier(item.column)}=?,`).join("")}translation_generation=translation_generation+?,translation_attempted_at=case when ?=1 then null else translation_attempted_at end,revision=revision+1,updated_at=?`,
      )
      .whereRaw("id=? and revision=?")
      .statement(
        ...changes.map((item) => item.value),
        projectionChanged ? 1 : 0,
        projectionChanged ? 1 : 0,
        updatedAt,
        input.entryId,
        input.expectedRevision,
      ),
    db
      .table("cms_modules")
      .where("id", row.module_id)
      .update({ entry_epoch: increment("entry_epoch", 1) })
      .statement(),
    ...markEntryLists(database, String(row.module_id), [], [input.entryId]),
  ];
  if (projectionChanged) statements.push(db
    .table("cms_index_search")
    .where("owner_id", input.entryId)
    .where("locale", "<>", locale)
    .delete()
    .statement());
  const references = await validateFixedInputReferences(database, cmsSiteOwnerId, schema, input.values);
  statements.unshift(...await prepareEntryReferenceGuards(database, references));
  statements.push(...prepareFixedReferenceWrites(database, { ownerType: "siteModuleEntry", ownerId: input.entryId, fields: Object.keys(encoded), locale, sourceLocale: locale, invalidateTranslations: projectionChanged, references }));
  const keys = Object.keys(encoded);
  for (let offset = 0; offset < keys.length; offset += 98) {
    const chunk = keys.slice(offset, offset + 98);
    const db = orm(database);
    statements.push(db
      .table("cms_index_search")
      .where("owner_id", input.entryId)
      .where("locale", locale)
      .whereIn("field_key", chunk)
      .delete()
      .statement());
  }
  const search = projectFixedSearchFields(schema, "siteModuleEntry", encoded, locale, { decode: decodeEntityValue });
  for (let offset = 0; offset < search.length; offset += 20) {
    const chunk = search.slice(offset, offset + 20);
    const db = orm(database);
    statements.push(db
      .table("cms_index_search")
      .insert(
        chunk.map((item) => ({
          owner_id: input.entryId,
          locale,
          field_key: item.fieldKey,
          position: 0,
          search_text: item.searchText,
        })),
      )
      .statement());
  }
  try {
    await database.batch(statements);
  } catch (error) {
    const db = orm(database);
    const latest = await db
      .table(layout.table)
      .select("revision")
      .where("id", input.entryId)
      .first<{ revision: number }>();
    if (!latest || Number(latest.revision) !== input.expectedRevision) throw new CmsConflictError("CMS entry revision conflict");
    const module = await db
      .table("cms_modules")
      .selectRaw("1 as present")
      .whereRaw(`id=? and ${entryDefinitionsMatchSql}`)
      .statement(row.module_id, JSON.stringify(schema.fields.map((field) => field.definition)))
      .first();
    if (!module) throw new CmsConflictError("CMS entry storage changed; retry the operation");
    throw error;
  }
  return { revision: input.expectedRevision + 1, translationChanged, projectionChanged, translationSource };
}
