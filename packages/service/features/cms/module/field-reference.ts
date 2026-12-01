import { fromExpression } from "@platform/database/clauses.ts";
import { orm } from "@platform/database/builder.ts";
import { entityTableExistsSql } from "@service/features/cms/entry/entity-presence.ts";
import { formatModuleReference } from "../value/index.ts";
import { CmsConflictError, CmsNotFoundError, CmsValidationError } from "../shared.ts";
import type { CmsFieldReference } from "../type-declaration.ts";
import { entryStorageFromRow } from "../entry/entity-layout.ts";
import { findEntityEntries } from "../entry/entity-lookup.ts";

export const moduleReference: CmsFieldReference = {
  resourceType: "module",
  async get(database, _siteId, id) {
    const entity = (await findEntityEntries(database, [id])).get(id);
    if (entity) return { reference: formatModuleReference(entity.moduleKey), id };
    return null;
  },
  async list(database, _siteId, ids, referenceModuleId) {
    if (!referenceModuleId) throw new CmsValidationError("Module reference field requires a target module ID");
    const unique = [...new Set(ids)];
    if (!unique.length) return [];
    const db = orm(database);
    const module = await db
      .table("cms_modules")
      .selectRaw(`key, fixed_schema_json, ${entityTableExistsSql()} as entity_active`)
      .whereRaw("id=?")
      .statement(referenceModuleId)
      .first<{ key: string; fixed_schema_json: string; entity_active: number }>();
    if (!module) throw new CmsNotFoundError("Referenced CMS Module not found");
    if (!/^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/.test(module.key)) throw new Error("Invalid fixed CMS module key");
    const storage = entryStorageFromRow(module);
    const layout = storage?.layout;
    if (!layout) throw new CmsConflictError("Referenced CMS entity table is missing");
    const table = `"${layout.table.replaceAll('"', '""')}"`;
    const found = new Set<string>();
    for (let offset = 0; offset < unique.length; offset += 99) {
      const chunk = unique.slice(offset, offset + 99);
      const db = orm(database);
      const rows = await db
        .table(fromExpression(table))
        .selectRaw("id")
        .whereRaw(`module_id=? and id in (${chunk.map(() => "?").join(",")})`)
        .statement(referenceModuleId, ...chunk)
        .all<{ id: string }>();
      for (const row of rows.results) found.add(row.id);
    }
    if (unique.some((id) => !found.has(id))) {
      throw new CmsConflictError("Referenced entry must belong to configured module");
    }
    const reference = formatModuleReference(module.key);
    return unique.map((id) => ({ reference, id }));
  },
};
