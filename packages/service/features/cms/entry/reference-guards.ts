import { orm } from "@platform/database/builder.ts";
import { entityTableExistsSql } from "@service/features/cms/entry/entity-presence.ts";
import type { Database, DatabaseStatement } from "@platform/capability/contracts.ts";
import { CmsNotFoundError, CmsValidationError } from "../shared.ts";
import type { FieldValueReference } from "../field/structured-references.ts";
import { parseCmsReference } from "../value/index.ts";

export async function prepareEntryReferenceGuards(database: Database, references: readonly FieldValueReference[]): Promise<DatabaseStatement[]> {
  const groups = new Map<string, Set<string>>();
  for (const reference of references) {
    if (reference.resourceType !== "module") continue;
    const parsed = reference.referenceKey && parseCmsReference(reference.referenceKey);
    if (!parsed || parsed.kind !== "module") throw new CmsValidationError("Nested Module reference key is invalid");
    const ids = groups.get(parsed.moduleKey) ?? new Set<string>();
    ids.add(reference.resourceId);
    groups.set(parsed.moduleKey, ids);
  }
  const statements: DatabaseStatement[] = [];
  for (const [key, ids] of groups) {
    if (!/^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/.test(key)) throw new CmsValidationError("Invalid CMS module key");
    const db = orm(database);
    const module = await db
      .table("cms_modules")
      .selectRaw(`id,${entityTableExistsSql()} as entity_active`)
      .whereRaw("key=? and status='active'")
      .statement(key)
      .first<{ id: string; entity_active: number }>();
    if (!module) throw new CmsNotFoundError("Referenced CMS Module not found");
    if (!module.entity_active) throw new CmsNotFoundError("Referenced CMS entity table is missing");
    const table = `"cms_entry_${key.replaceAll('"', '""')}"`;
    const list = [...ids];
    for (let offset = 0; offset < list.length; offset += 100) {
      const chunk = list.slice(offset, offset + 100);
      const db = orm(database);
      statements.push(db.table().selectRaw(`1 * (case when exists (select 1 from cms_modules where id=? and key=? and status='active' and ${entityTableExistsSql()}=?) and not exists (select 1 from json_each(?) requested where not exists (select 1 from ${table} entry where entry.id=requested.value and entry.module_id=?)) then 1 else json_extract('referenced entry changed', '$') end) as valid`).statement(module.id, key, module.entity_active, JSON.stringify(chunk), module.id));
    }
  }
  return statements;
}
