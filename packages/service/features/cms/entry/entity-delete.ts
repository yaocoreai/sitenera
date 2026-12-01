import { prepareCmsTranslationRetirement } from "../translation-sources.ts";
import { pageDetailBase } from "../theme/details.ts";
import { cmsSiteOwnerId } from "../site/document.ts";
import { fromExpression } from "@platform/database/clauses.ts";
import { orm } from "@platform/database/builder.ts";
import { increment } from "@platform/database/expression.ts";
import { markEntryLists } from "./list-cache.ts";
import { entityTableExistsSql } from "@service/features/cms/entry/entity-presence.ts";
import type { Database, DatabaseStatement } from "@platform/capability/contracts.ts";
import { maxCompoundSelectTerms } from "../../../common/database/limits.ts";
import { CmsConflictError, CmsValidationError } from "../shared.ts";
import { listEntityTables } from "./entity-lookup.ts";
import { fixedTablesExist } from "./fixed-tables.ts";
import type { EntityLayout } from "./entity-layout.ts";

function identifier(value: string) { return `"${value.replaceAll('"', '""')}"`; }

export async function deleteEntityEntry(database: Database, layout: EntityLayout, input: Readonly<{
  entryId: string; moduleId: string; revision: number; pageId: string | null; parentId: string | null; active: boolean;
}>) {
  const table = identifier(layout.table);
  if (!await fixedTablesExist(database, [layout.table, "cms_index_references", "cms_index_search"])) throw new CmsValidationError("CMS entity table is missing");
  const db = orm(database);
  const snapshots = await db
    .table("cms_modules")
    .select("id", "entry_epoch")
    .orderBy("id")
    .getResult<{ id: string; entry_epoch: number }>();
  const entities = (await listEntityTables(database)).sort((a, b) => a.table.localeCompare(b.table));
  const active = await db
    .table("cms_modules")
    .selectRaw("count(*) as count")
    .whereRaw(entityTableExistsSql())
    .first<{ count: number }>();
  if (Number(active?.count ?? 0) !== entities.length) throw new CmsValidationError("CMS entity table is missing");
  const statements: DatabaseStatement[] = [];
  const snapshot = snapshots.results;
  for (let offset = 0; offset < Math.max(snapshot.length, 1); offset += 500) {
    const chunk = snapshot.slice(offset, offset + 500).map((module) => ({ id: module.id, epoch: Number(module.entry_epoch) }));
    const db = orm(database);
    statements.push(db.table().selectRaw("1 * (case when (select count(*) from cms_modules)=? and not exists (\n      select 1 from json_each(?) item left join cms_modules module on module.id=json_extract(item.value,'$.id')\n      where module.id is null or module.entry_epoch<>cast(json_extract(item.value,'$.epoch') as integer)\n    ) then 1 else json_extract('entity state changed', '$') end) as valid", snapshot.length, JSON.stringify(chunk)).statement());
  }
  statements.push(db.table().selectRaw(`1 * (case when exists (select 1 from ${table} where id=? and module_id=? and revision=?) then 1 else json_extract('entity revision changed', '$') end) as valid`).statement(input.entryId, input.moduleId, input.revision));
  if (input.pageId) statements.push(db.table().selectRaw("1 * (case when not exists (select 1 from cms_pages where id=? and route_path='/') then 1 else json_extract('home page', '$') end) as valid", input.pageId).statement());
  statements.push(db.table().selectRaw("1 * (case when not exists (select 1 from cms_index_references where resource_type='module' and resource_id=?) then 1 else json_extract('entity referenced', '$') end) as valid", input.entryId).statement());
  for (let offset = 0; offset < entities.length; offset += maxCompoundSelectTerms) {
    const chunk = entities.slice(offset, offset + maxCompoundSelectTerms);
    const children = chunk.map((module) => `select 1 from ${identifier(module.table)} where parent_entry_id=?`).join(" union all ");
    const db = orm(database);
    statements.push(db.table().selectRaw(`1 * (case when not exists (${children}) then 1 else json_extract('entity has children', '$') end) as valid`).statement(...chunk.map(() => input.entryId)));
  }
  statements.push(db.table("cms_index_search").where("owner_id", input.entryId).delete().statement());
  statements.push(db.table("cms_category_list_orders").deleteFrom()
    .whereRaw("entry_id=? or category_entry_id=?", input.entryId, input.entryId).statement());
  statements.push(db
    .table("cms_index_references")
    .where("owner_type", "siteModuleEntry")
    .where("owner_id", input.entryId)
    .delete()
    .statement());
  statements.push(db
    .table(fromExpression(table))
    .deleteFrom()
    .whereRaw("id=? and module_id=? and revision=?")
    .statement(input.entryId, input.moduleId, input.revision));
  if (input.pageId) statements.push(db
    .table("cms_pages")
    .deleteFrom()
    .whereRaw("id=? and changes()=1", input.pageId)
    .statement());
  if (input.pageId) statements.push(prepareCmsTranslationRetirement(database,
    pageDetailBase(cmsSiteOwnerId, input.moduleId, input.entryId), input.revision, input.pageId));
  statements.push(...markEntryLists(database, input.moduleId, input.active ? [null, input.parentId] : [], [input.entryId]));
  statements.push(db
    .table("cms_modules")
    .where("id", input.moduleId)
    .update({ entry_epoch: increment("entry_epoch", 1) })
    .statement());
  try {
    await database.batch(statements);
  } catch (error) {
    const db = orm(database);
    const current = await db
      .table(fromExpression(table))
      .selectRaw("revision")
      .whereRaw("id=?")
      .statement(input.entryId)
      .first<{ revision: number }>();
    if (!current || Number(current.revision) !== input.revision) throw new CmsConflictError("CMS entry not found or revision conflict");
    if (input.pageId && await db
      .table("cms_pages")
      .selectRaw("1 as present")
      .whereRaw("id=? and route_path='/'", input.pageId)
      .first()) throw new CmsConflictError("CMS home page cannot be deleted");
    const referenced = await db
      .table("cms_index_references")
      .selectRaw("1 as present")
      .whereRaw("resource_type='module' and resource_id=?", input.entryId)
      .limitRaw("1")
      .first();
    if (referenced) throw new CmsConflictError("CMS entry delete is blocked by references");
    const latest = await db
      .table("cms_modules")
      .select("id", "entry_epoch")
      .orderBy("id")
      .getResult<{ id: string; entry_epoch: number }>();
    if (JSON.stringify(latest.results) !== JSON.stringify(snapshot)) throw new CmsConflictError("CMS entry state changed concurrently");
    for (const module of entities) {
      const db = orm(database);
      if (await db
        .table(fromExpression(identifier(module.table)))
        .selectRaw("1 as present")
        .whereRaw("parent_entry_id=?")
        .limitRaw("1")
        .statement(input.entryId)
        .first()) throw new CmsConflictError("CMS entry delete is blocked by child entries");
    }
    throw error;
  }
  return { id: input.entryId, deleted: true as const };
}
