import { orm } from "@platform/database/builder.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { FieldValueReference } from "../field/structured-references.ts";

export type FixedInputReference = FieldValueReference & Readonly<{ fieldKey: string }>;

export async function hasFixedResourceReference(database: Database, resourceTypes: readonly string[], resourceId: string) {
  if (!resourceTypes.length) return false;
  const db = orm(database);
  const table = await db
    .table("sqlite_master")
    .selectRaw("1 as present")
    .whereRaw("type='table' and name=?", "cms_index_references")
    .first();
  if (!table) return false;
  for (let offset = 0; offset < resourceTypes.length; offset += 99) {
    const chunk = resourceTypes.slice(offset, offset + 99);
    const db = orm(database);
    const row = await db
      .table("cms_index_references")
      .selectRaw("1 as present")
      .whereRaw(`resource_id=? and resource_type in (${chunk.map(() => "?").join(",")})`)
      .limitRaw("1")
      .statement(resourceId, ...chunk)
      .first();
    if (row) return true;
  }
  return false;
}

export function prepareFixedReferenceWrites(database: Database, input: Readonly<{
  ownerType: "site" | "siteModule" | "siteModuleEntry";
  ownerId: string;
  fields: readonly string[];
  locale: string;
  sourceLocale: string;
  invalidateTranslations?: boolean;
  replaceExisting?: boolean;
  references: readonly FixedInputReference[];
}>) {
  const allowed = new Set(input.fields);
  if (input.references.some((reference) => !allowed.has(reference.fieldKey))) throw new Error("Fixed CMS reference does not belong to the changed fields");
  const statements = [];
  const db = orm(database);
  if (input.invalidateTranslations) statements.push(db
    .table("cms_index_references")
    .where("owner_type", input.ownerType)
    .where("owner_id", input.ownerId)
    .where("locale", "<>", input.sourceLocale)
    .delete()
    .statement());
  if (input.replaceExisting !== false) {
    const fields = [...allowed];
    for (let offset = 0; offset < fields.length; offset += 97) {
      const chunk = fields.slice(offset, offset + 97);
      const db = orm(database);
      statements.push(db
        .table("cms_index_references")
        .where("owner_type", input.ownerType)
        .where("owner_id", input.ownerId)
        .where("locale", input.locale)
        .whereIn("field_key", chunk)
        .delete()
        .statement());
    }
  }
  const seen = new Set<string>();
  const unique: FixedInputReference[] = [];
  for (const reference of input.references) {
    const key = JSON.stringify([reference.fieldKey, reference.path, reference.resourceType, reference.resourceId]);
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(reference);
  }
  for (let offset = 0; offset < unique.length; offset += 12) {
    const chunk = unique.slice(offset, offset + 12);
    const db = orm(database);
    statements.push(db
      .table("cms_index_references")
      .insertValues(
        [
          "owner_type",
          "owner_id",
          "field_key",
          "locale",
          "path",
          "resource_type",
          "resource_id",
          "reference_key",
        ],
        chunk.map(() => "(?,?,?,?,?,?,?,?)").join(","),
      )
      .statement(
        ...chunk.flatMap((reference) => [
          input.ownerType,
          input.ownerId,
          reference.fieldKey,
          input.locale,
          reference.path,
          reference.resourceType,
          reference.resourceId,
          reference.referenceKey ?? null,
        ]),
      ));
  }
  return statements;
}
