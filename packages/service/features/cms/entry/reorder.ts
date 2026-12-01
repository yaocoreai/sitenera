import { fromExpression } from "@platform/database/clauses.ts";
import { orm } from "@platform/database/builder.ts";
import { increment } from "@platform/database/expression.ts";
import type { Database } from "@platform/capability/contracts.ts";
import { CmsConflictError, CmsNotFoundError, CmsValidationError, uuid } from "../shared.ts";
import { cmsSiteOwnerId } from "../site/document.ts";
import { requireOperationalSite } from "../site/lifecycle.ts";
import { readCmsSiteLocales } from "../site/locales.ts";
import { entryDefinitionsMatchSql, parseEntityLayout, readEntryStorage, type EntityLayout } from "./entity-layout.ts";
import { markCategoryOrderPublication, markEntryLists, readQueryModule } from "./list-cache.ts";
import { entityTableExistsSql } from "./entity-presence.ts";
import { categoryListSql, type CategoryListScope } from "./category-list.ts";
import { fixedTablesExist } from "./fixed-tables.ts";

export type EntryOrderDirection = "asc" | "desc";

type OrderedEntry = {
  id: string;
  sortOrder: number;
  createdAt?: string;
};

export type EntryReorderPlacement<T> = {
  entries: T[];
  anchor: number;
  unchanged: boolean;
};

export function reorderModuleEntries<T extends OrderedEntry>(
  entries: readonly T[],
  pageEntries: readonly { id: string }[],
  direction: EntryOrderDirection,
  movedId: string,
  createdAtDirection: EntryOrderDirection = "asc",
  distinctDropRanks = false,
): EntryReorderPlacement<T> | null {
  const sorted = [...entries].sort((left, right) => compareEntries(left, right, direction, createdAtDirection));
  const moved = sorted.find((entry) => entry.id === movedId);
  const nextIndex = pageEntries.findIndex((entry) => entry.id === movedId);
  if (!moved || nextIndex < 0) return null;

  const afterId = pageEntries[nextIndex + 1]?.id;
  const beforeId = pageEntries[nextIndex - 1]?.id;
  const without = sorted.filter((entry) => entry.id !== movedId);
  const afterIndex = afterId ? without.findIndex((entry) => entry.id === afterId) : -1;
  const beforeIndex = beforeId ? without.findIndex((entry) => entry.id === beforeId) : -1;
  if ((afterId && afterIndex < 0) || (beforeId && beforeIndex < 0)) return null;
  const insertAt = afterId ? afterIndex : beforeId ? beforeIndex + 1 : 0;

  const packed = [...without.slice(0, insertAt), moved, ...without.slice(insertAt)];
  const dropNeighbors = distinctDropRanks ? new Set(packed.slice(Math.max(0, insertAt - 1), insertAt + 2).map(({ id }) => id)) : undefined;
  const next = assignSortOrders(packed, direction, createdAtDirection, dropNeighbors);
  const unchanged = next.every(
    (entry, index) => entry.id === sorted[index]?.id && entry.sortOrder === sorted[index]?.sortOrder,
  );
  const anchor = next.findIndex((entry) => entry.id === movedId);
  return { entries: unchanged ? sorted : next, anchor, unchanged };
}

export type EntryReorderInput = {
  moduleId: string;
  entryId: string;
  direction: EntryOrderDirection;
  afterEntryId?: string;
  beforeEntryId?: string;
  parentEntryId?: string | null;
  createdAtDirection?: EntryOrderDirection;
  categoryList?: CategoryListScope;
};

export async function applyEntryReorder(database: Database, input: EntryReorderInput) {
  const moduleId = uuid(input.moduleId, "moduleId");
  const entryId = uuid(input.entryId, "entryId");
  const parent = input.parentEntryId == null ? input.parentEntryId : uuid(input.parentEntryId, "parentEntryId");
  const siblingsOnly = parent !== undefined;
  const afterEntryId = input.afterEntryId === undefined ? undefined : uuid(input.afterEntryId, "afterEntryId");
  const beforeEntryId = input.beforeEntryId === undefined ? undefined : uuid(input.beforeEntryId, "beforeEntryId");
  if (afterEntryId === entryId || beforeEntryId === entryId) throw new CmsValidationError("Reorder target must be another entry");
  await requireOperationalSite(database, cmsSiteOwnerId);
  if (input.categoryList) {
    if (siblingsOnly || input.direction !== "desc" || input.createdAtDirection) {
      throw new CmsValidationError("A declared category list has its own membership and order");
    }
    return applyCategoryListReorder(database, moduleId, entryId, input.categoryList, beforeEntryId, afterEntryId);
  }
  const storage = await readEntryStorage(database, moduleId);
  const layout = storage?.layout;
  if (!layout) throw new CmsConflictError("CMS entity table is missing");
  const table = quoteIdentifier(layout.table);
  const db = orm(database);
  const listed = await db
    .table(fromExpression(`${table} entry join cms_modules module on module.id=entry.module_id`))
    .selectRaw("entry.id, entry.sort_order, entry.revision, entry.parent_entry_id, entry.status, entry.created_at, module.entry_epoch, json_extract(module.fixed_schema_json, '$.listCreatedAt') as list_created_at")
    .whereRaw(`entry.module_id=?${parent === null ? " and entry.parent_entry_id is null" : parent === undefined ? "" : " and entry.parent_entry_id=?"}`)
    .statement(moduleId, ...(typeof parent === "string" ? [parent] : []))
    .all<{
      id: string;
      sort_order: number;
      revision: number;
      parent_entry_id: string | null;
      status: string;
      created_at: string;
      entry_epoch: number;
      list_created_at: string | null;
    }>();
  const rows = listed.results.map((row) => ({
    id: row.id, sortOrder: Number(row.sort_order), revision: Number(row.revision),
    parentId: row.parent_entry_id, status: row.status,
    createdAt: siblingsOnly || input.createdAtDirection ? row.created_at : undefined,
  }));
  if (!rows.some((row) => row.id === entryId)) throw new CmsNotFoundError("CMS entry not found");
  const pageEntries = [
    ...(beforeEntryId ? [{ id: beforeEntryId }] : []),
    { id: entryId },
    ...(afterEntryId ? [{ id: afterEntryId }] : []),
  ];
  const publicCreatedAtDirection = listed.results[0]?.list_created_at === "desc" ? "desc" : "asc";
  const distinctDropRanks = input.createdAtDirection !== undefined && input.createdAtDirection !== publicCreatedAtDirection;
  const placed = reorderModuleEntries(rows, pageEntries, input.direction, entryId, input.createdAtDirection, distinctDropRanks);
  if (!placed) throw new CmsValidationError(siblingsOnly ? "Reorder target must have the same parent" : "Reorder target is not in this module");
  if ((siblingsOnly || input.createdAtDirection !== undefined) && !matchesDropNeighbors(placed, beforeEntryId, afterEntryId)) {
    throw new CmsConflictError("CMS entry order changed");
  }
  const current = new Map(rows.map((row) => [row.id, row]));
  const changed = placed.entries.filter((entry) => entry.sortOrder !== current.get(entry.id)?.sortOrder);
  if (placed.unchanged || changed.length === 0) return { saved: false, anchor: placed.anchor, located: true, changedIds: [] as string[] };
  const now = new Date().toISOString();
  const updates = changed.map((entry) => orm(database)
    .table(fromExpression(table))
    .updateRaw("sort_order=?, revision=revision+1, updated_at=?")
    .whereRaw("id=? and module_id=? and revision=?")
    .statement(entry.sortOrder, now, entry.id, moduleId, current.get(entry.id)?.revision));
  const epoch = Number(listed.results[0]!.entry_epoch);
  const updateEpoch = orm(database)
    .table("cms_modules")
    .where("id", moduleId)
    .update({ entry_epoch: increment("entry_epoch", 1) })
    .statement();
  const guardEpoch = db.table().selectRaw(
    "1 * (case when exists (select 1 from cms_modules where id=? and entry_epoch=?) then 1 else json_extract('entry order changed' || coalesce((select max(id) from cms_modules), ''), '$') end) as valid",
    moduleId, epoch + 1,
  ).statement();
  const snapshot = changed.map(({ id, revision }) => ({ id, revision }));
  const guardRevisions = db.table().selectRaw(`
    1 * (case when not exists (
      select 1 from json_each(?) expected left join ${table} entry
        on entry.module_id=? and entry.id=json_extract(expected.value,'$.id')
      where entry.id is null or entry.revision<>cast(json_extract(expected.value,'$.revision') as integer)
    ) then 1 else json_extract('entry revision changed', '$') end) as valid
  `, JSON.stringify(snapshot), moduleId).statement();
  const guards = [updateEpoch, guardEpoch, entryLayoutGuard(database, moduleId, layout), guardRevisions];
  let written;
  try {
    written = await database.batch([
      ...guards,
      ...updates,
      ...markEntryLists(database, moduleId, changed.flatMap(row => row.status === "active" ? [null, row.parentId] : []), changed.map(row => row.id)),
    ]);
  } catch (error) {
    const module = await db.table("cms_modules").select("entry_epoch").where("id", moduleId).first<{ entry_epoch: number }>();
    if (Number(module?.entry_epoch) !== epoch) throw new CmsConflictError("CMS entry order changed");
    const revisions = await db.table(fromExpression(table)).selectRaw("id, revision").whereRaw(
      "module_id=? and id in (select json_extract(value,'$.id') from json_each(?))",
      moduleId, JSON.stringify(snapshot),
    ).statement().all<{ id: string; revision: number }>();
    if (revisions.results.length !== snapshot.length || revisions.results.some(({ id, revision }) => Number(revision) !== current.get(id)?.revision)) {
      throw new CmsConflictError("CMS entry revision conflict");
    }
    throw error;
  }
  const updatesWritten = written.slice(guards.length, guards.length + updates.length);
  if (updatesWritten.some((result) => result.rowsWritten !== 1)) throw new CmsConflictError("CMS entry revision conflict");
  return { saved: true, anchor: placed.anchor, located: true, changedIds: changed.map((entry) => entry.id) };
}

async function applyCategoryListReorder(
  database: Database, moduleId: string, entryId: string, scope: CategoryListScope,
  beforeEntryId?: string, afterEntryId?: string,
) {
  const module = await readQueryModule(database, moduleId);
  const site = await readCmsSiteLocales(database);
  if (!module?.entity_active || !site) throw new CmsNotFoundError("CMS category list not found");
  const layout = parseEntityLayout(module.fixed_schema_json, module.key);
  const list = categoryListSql(layout, module.fixed_schema_json, module.parent_key, scope, site.defaultLocale);
  if (!await fixedTablesExist(database, [list.table])) throw new CmsNotFoundError("CMS category list not found");
  const db = orm(database);
  const { results } = await db.table(fromExpression(`${quoteIdentifier(layout.table)} entry`))
    .selectRaw(`entry.id, entry.created_at, ${list.sortOrder} as sort_order,
      content.entry_epoch, taxonomy.id as taxonomy_id, taxonomy.entry_epoch as taxonomy_epoch, taxonomy.revision as taxonomy_revision`)
    .withRaw(`recursive ${list.cte}`, list.root)
    .joinRaw("join cms_modules content on content.id=entry.module_id")
    .joinRaw("join cms_modules taxonomy on taxonomy.key=?", list.taxonomyKey)
    .joinRaw(list.orderJoin, ...list.orderArgs)
    .whereRaw(`entry.module_id=? and ${list.predicate}`, moduleId, ...list.membershipArgs)
    .statement().all<{
      id: string; created_at: string; sort_order: number; entry_epoch: number;
      taxonomy_id: string; taxonomy_epoch: number; taxonomy_revision: number;
    }>();
  const rows = results.map((row) => ({ id: row.id, createdAt: row.created_at, sortOrder: Number(row.sort_order) }));
  const requested = [beforeEntryId, entryId, afterEntryId].flatMap((id) => id ? [{ id }] : []);
  const placed = reorderModuleEntries(rows, requested, "desc", entryId, list.createdAtDirection);
  const snapshot = results[0];
  if (!placed || !snapshot) throw new CmsValidationError("Reorder targets must belong to the declared category list");
  if (!matchesDropNeighbors(placed, beforeEntryId, afterEntryId)) {
    throw new CmsConflictError("CMS category list order changed");
  }
  if (placed.unchanged) return { saved: false, anchor: placed.anchor, located: true, changedIds: [] as string[] };
  const current = new Map(rows.map((row) => [row.id, row.sortOrder]));
  const changed = placed.entries.filter((entry) => entry.sortOrder !== current.get(entry.id));
  const taxonomyEpoch = Number(snapshot.taxonomy_epoch) + (snapshot.taxonomy_id === moduleId ? 1 : 0);
  const epoch = Number(snapshot.entry_epoch);
  try {
    await database.batch([
      db.table("cms_modules").updateRaw("entry_epoch=entry_epoch+case when id=? then 1 else 0 end")
        .whereRaw("id in (?,?)").statement(moduleId, moduleId, snapshot.taxonomy_id),
      db.table().selectRaw(`1 * (case when exists (
        select 1 from cms_modules where id=? and entry_epoch=? and revision=?
      ) and exists (
        select 1 from cms_modules where id=? and entry_epoch=? and revision=?
      ) then 1 else json_extract('category list order changed', '$') end) as valid`,
      moduleId, epoch + 1, module.revision, snapshot.taxonomy_id, taxonomyEpoch, Number(snapshot.taxonomy_revision)).statement(),
      ...changed.map(({ id, sortOrder }) => db.table("cms_category_list_orders")
        .insertValues(["module_id", "list_key", "category_entry_id", "entry_id", "sort_order"], "(?,?,?,?,?)",
          moduleId, scope.listKey, list.root, id, sortOrder)
        .onConflictRaw("(module_id,list_key,category_entry_id,entry_id) do update set sort_order=excluded.sort_order")
        .statement()),
      markCategoryOrderPublication(database, moduleId),
    ]);
  } catch (error) {
    const latest = await db.table("cms_modules").selectRaw("id,entry_epoch,revision")
      .whereRaw("id in (?,?)", moduleId, snapshot.taxonomy_id)
      .statement().all<{ id: string; entry_epoch: number; revision: number }>();
    const byId = new Map(latest.results.map((row) => [row.id, row]));
    const content = byId.get(moduleId);
    const taxonomy = byId.get(snapshot.taxonomy_id);
    if (Number(content?.entry_epoch) !== epoch || Number(content?.revision) !== Number(module.revision)
      || Number(taxonomy?.entry_epoch) !== Number(snapshot.taxonomy_epoch) || Number(taxonomy?.revision) !== Number(snapshot.taxonomy_revision)) {
      throw new CmsConflictError("CMS category list order changed");
    }
    throw error;
  }
  return { saved: changed.length > 0, anchor: placed.anchor, located: true, changedIds: changed.map((entry) => entry.id) };
}

function matchesDropNeighbors(placement: EntryReorderPlacement<OrderedEntry>, before?: string, after?: string) {
  return !before || !after
    || (placement.entries[placement.anchor - 1]?.id === before && placement.entries[placement.anchor + 1]?.id === after);
}

function compareEntries(left: OrderedEntry, right: OrderedEntry, direction: EntryOrderDirection, createdAtDirection: EntryOrderDirection) {
  const order = direction === "asc" ? left.sortOrder - right.sortOrder : right.sortOrder - left.sortOrder;
  return order || compareEntryTies(left, right, createdAtDirection);
}

function compareEntryTies(left: OrderedEntry, right: OrderedEntry, createdAtDirection: EntryOrderDirection) {
  const byCreation = left.createdAt !== undefined && right.createdAt !== undefined ? left.createdAt.localeCompare(right.createdAt) : 0;
  const byId = left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
  return createdAtDirection === "desc" ? -(byCreation || byId) : byCreation || byId;
}

function assignSortOrders<T extends OrderedEntry>(
  entries: readonly T[], direction: EntryOrderDirection, createdAtDirection: EntryOrderDirection, distinctEntryIds?: ReadonlySet<string>,
): T[] {
  const next = [...entries];
  const ascending = direction === "asc";
  const step = ascending ? 1 : -1;
  let lower = next[ascending ? 0 : next.length - 1]!;
  for (let index = ascending ? 1 : next.length - 2; index >= 0 && index < next.length; index += step) {
    const entry = next[index]!;
    const tie = ascending ? compareEntryTies(lower, entry, createdAtDirection) : compareEntryTies(entry, lower, createdAtDirection);
    const requiresDistinctOrder = distinctEntryIds?.has(entry.id) || distinctEntryIds?.has(lower.id);
    const minimum = lower.sortOrder + (tie > 0 || requiresDistinctOrder ? 1 : 0);
    if (entry.sortOrder < minimum) next[index] = { ...entry, sortOrder: minimum };
    lower = next[index]!;
  }
  return next;
}

function quoteIdentifier(name: string) {
  return `"${name.replaceAll("\"", "\"\"")}"`;
}

function entryLayoutGuard(database: Database, moduleId: string, layout: EntityLayout) {
  const state = { sql: `${entityTableExistsSql()} and ${entryDefinitionsMatchSql}`, values: [JSON.stringify(layout.schema.fields.map((field) => field.definition))] };
  const db = orm(database);
  return db.table().selectRaw(`1 * (case when exists (select 1 from cms_modules where id=? and ${state.sql}) then 1 else json_extract('entry layout changed' || coalesce((select max(id) from cms_modules), ''), '$') end) as valid`).statement(moduleId, ...state.values);
}
