import { fromExpression } from "@platform/database/clauses.ts";
import { orm } from "@platform/database/builder.ts";
import type { Cache, Database } from "@platform/capability/contracts.ts";
import { readQueryMemo } from "@platform/service/query-memo.ts";
import { CmsValidationError, uuid } from "../shared.ts";
import { writeRefsInBatches } from "../page/ref-cache.ts";
import { entityTableExistsSql } from "./entity-presence.ts";
import { moduleKeyPattern } from "../contract/manifest-rules.ts";

export type ListScope = { moduleId: string; parentId: string };
type ListModule = { key: string; revision: number; fixed_schema_json: string; list_generation: string | null; list_parent_table_key?: string | null };
type ListRecord = { generation: string; direction: string; revision: number; ids: string[] };
const categoryOrderPublication = "category-order";

export function listCacheKey({ moduleId, parentId }: ListScope) {
  return parentId ? `entry-list:${moduleId}:${parentId}` : `module-list:${moduleId}`;
}

export function listParent(input: Record<string, unknown>) {
  if (input.list === undefined) return undefined;
  if (input.keyword || input.parentBranchIds || input.categoryBranch || input.categoryList || input.sort || input.requirePage === true || (Array.isArray(input.filters) && input.filters.length) || input.requireActive !== true) {
    throw new CmsValidationError("Standard lists require active entries and their declared order");
  }
  return input.list === "module" ? "" : uuid(input.list, "parentEntryId");
}

export function markEntryLists(database: Database, moduleId: string, parents: readonly (string | null)[], entries: readonly string[]) {
  const scopes = [...parents, ...entries.map(id => `entry:${id}`)];
  return [...new Set(scopes.map(parent => parent ?? ""))].map(parent => markListPublication(database, moduleId, parent));
}

export function markCategoryOrderPublication(database: Database, moduleId: string) {
  return markListPublication(database, moduleId, categoryOrderPublication);
}

function markListPublication(database: Database, moduleId: string, scope: string) {
  return orm(database)
    .table("cms_list_publications")
    .insertValues(
      ["module_id", "scope_key", "generation", "pending"],
      "(?,?,?,1)",
      moduleId,
      scope,
      crypto.randomUUID(),
    )
    .onConflictRaw("(module_id,scope_key) do update set generation=excluded.generation,pending=1")
    .statement();
}

export async function readQueryModule(database: Database, moduleId: string, parent?: string, checkPendingEntries = false) {
  const generation = parent === undefined ? "null" : "(select generation from cms_list_publications where module_id=cms_modules.id and scope_key=?)";
  const pending = checkPendingEntries ? "exists (select 1 from cms_list_publications where pending=1 and module_id=cms_modules.id and scope_key like 'entry:%')" : "0";
  const parentTableKey = parent
    ? `(select p.key from cms_modules p where p.key=cms_modules.parent_key and ${entityTableExistsSql("p")})`
    : "null";
  const db = orm(database);
  return db
    .table("cms_modules")
    .selectRaw(
      `id,key,type,visibility,parent_key,route_prefix,revision,fixed_schema_json,${pending} as pending_entries,${generation} as list_generation,${parentTableKey} as list_parent_table_key,${entityTableExistsSql()} as entity_active`,
    )
    .whereRaw("id=?")
    .statement(...(parent === undefined ? [] : [parent]), moduleId)
    .first<{
      id: string;
      key: string;
      type: string;
      visibility: string;
      parent_key: string | null;
      route_prefix: string;
      revision: number;
      pending_entries: number;
      list_generation: string | null;
      list_parent_table_key: string | null;
      fixed_schema_json: string;
      entity_active: number;
    }>();
}

function directionOf(module: ListModule) {
  return JSON.parse(module.fixed_schema_json).listCreatedAt === "desc" ? "desc" : "asc";
}

async function listParentTable(database: Database, moduleId: string) {
  const db = orm(database);
  const parent = await db
    .table("cms_modules")
    .as("m")
    .selectRaw("p.key")
    .joinRaw("join cms_modules p on p.key=m.parent_key")
    .whereRaw(`m.id=? and ${entityTableExistsSql("p")}`)
    .statement(moduleId)
    .first<{ key: string }>();
  return parentEntityTable(parent?.key);
}

function parentEntityTable(key: string | null | undefined) {
  return key && moduleKeyPattern.test(key) ? `"cms_entry_${key}"` : undefined;
}

async function rebuild(database: Database, cache: Cache | undefined, scope: ListScope, module: ListModule, knownDirection?: ListRecord["direction"]) {
  if (!moduleKeyPattern.test(module.key)) throw new Error("Invalid list module key");
  const direction = knownDirection ?? directionOf(module);
  const db = orm(database);
  const query = db
    .table(fromExpression(`"cms_entry_${module.key}"`))
    .selectRaw("id")
    .whereRaw(`module_id=? and status='active'${scope.parentId ? " and parent_entry_id=?" : ""}`)
    .orderByRaw(`sort_order desc,created_at ${direction},id ${direction}`)
    .statement();
  const rows = await query.bind(scope.moduleId, ...(scope.parentId ? [scope.parentId] : [])).all<{ id: string }>();
  const ids = rows.results.map(row => row.id);
  if (!cache) return ids;
  if (scope.parentId && !ids.length) {
    const parentTable = module.list_parent_table_key === undefined
      ? await listParentTable(database, scope.moduleId)
      : parentEntityTable(module.list_parent_table_key);
    const db = orm(database);
    if (!parentTable || !await db
      .table(fromExpression(parentTable))
      .selectRaw("1 as present")
      .whereRaw("id=?")
      .statement(scope.parentId)
      .first()) {
      if (module.list_generation) await cache.delete(listCacheKey(scope));
      return ids;
    }
  }
  const value: ListRecord = { generation: module.list_generation ?? "", direction, revision: module.revision, ids };
  await cache.put(listCacheKey(scope), JSON.stringify(value));
  return ids;
}

const loads = new WeakMap<Cache, Map<string, Promise<string[]>>>();
export function readListIds(database: Database, cache: Cache | undefined, scope: ListScope, module: ListModule) {
  if (!cache) return rebuild(database, undefined, scope, module);
  const key = listCacheKey(scope);
  const direction = directionOf(module);
  const version = JSON.stringify([key, module.revision, module.list_generation, direction]);
  const request = readQueryMemo()?.entryLists;
  const saved = request?.get(version);
  if (saved) return saved;
  let active = loads.get(cache);
  if (!active) loads.set(cache, active = new Map());
  let pending = active.get(version);
  if (!pending) {
    pending = (async () => {
      const raw = await cache.get(key);
      if (raw) {
        let parsed: ListRecord | null = null;
        try { parsed = JSON.parse(raw); } catch {   }
        if (parsed?.generation === (module.list_generation ?? "") && parsed.revision === module.revision && parsed.direction === direction && Array.isArray(parsed.ids)) return parsed.ids;
      }
      return rebuild(database, cache, scope, module, direction);
    })().finally(() => active.delete(version));
    active.set(version, pending);
  }
  request?.set(version, pending);
  return pending;
}

export async function refreshPendingLists(database: Database, cache: Cache, refreshEntry: (id: string) => Promise<void>, moduleId?: string) {
  const db = orm(database);
  const records = await db
    .table("cms_list_publications")
    .as("l")
    .selectRaw(
      "l.scope_key,m.id,m.key,m.revision,m.fixed_schema_json,l.generation as list_generation",
    )
    .joinRaw("join cms_modules m on m.id=l.module_id")
    .whereRaw(`l.pending=1${moduleId ? " and m.id=?" : ""}`)
    .orderByRaw(`l.module_id,l.scope_key${moduleId ? "" : " limit 32"}`)
    .statement(...(moduleId ? [moduleId] : []))
    .all<ListModule & { id: string; scope_key: string }>();
  await writeRefsInBatches(records.results, async (row) => {
    if (row.scope_key.startsWith("entry:")) await refreshEntry(row.scope_key.slice(6));
    else if (row.scope_key !== categoryOrderPublication) await rebuild(database, cache, { moduleId: row.id, parentId: row.scope_key }, row);
  });
  return records.results;
}

export async function acknowledgeLists(database: Database, rows: readonly {id: string; scope_key: string; list_generation: string | null}[]) {
  for (let i = 0; i < rows.length; i += 64) {
    const batch = rows.slice(i, i + 64);
    const results = await database.batch(batch.map(row => {
      const db = orm(database);
      const query = db
        .table("cms_list_publications")
        .where("module_id", row.id)
        .where("scope_key", row.scope_key)
        .where("generation", row.list_generation);
      return (row.scope_key.startsWith("entry:") || row.scope_key === categoryOrderPublication ? query.delete() : query.update({pending: 0})).statement();
    }));
    for (const [index, row] of batch.entries()) {
      if (row.scope_key.startsWith("entry:") && results[index].rowsWritten === 0) {
        const db = orm(database);
        await db
          .table("cms_list_publications")
          .insertUsing(
            ["module_id", "scope_key", "generation", "pending"],
            "select id,?,?,1 from cms_modules where id=?",
            row.scope_key,
            crypto.randomUUID(),
            row.id,
          )
          .onConflictRaw("(module_id,scope_key) do nothing")
          .run();
      }
    }
  }
}

export async function warmEntryLists(database: Database, cache: Cache, moduleId: string, table: string) {
  const db = orm(database);
  const module = await db
    .table("cms_modules")
    .select("key", "revision", "fixed_schema_json")
    .where("id", moduleId)
    .first<ListModule>();
  if (!module || !moduleKeyPattern.test(module.key) || table !== `cms_entry_${module.key}`) throw new Error("Invalid list module");
  const direction = directionOf(module);
  const parentTable = await listParentTable(database, moduleId);
  const validScope = parentTable ? `(scope_key='' or scope_key in (select id from ${parentTable}))` : "scope_key=''";
  const [versions, members, parents] = await database.batch([
    db
      .table("cms_list_publications")
      .selectRaw("scope_key,generation")
      .whereRaw(`module_id=? and ${validScope}`)
      .statement(moduleId),
    db
      .table(fromExpression(`"${table}"`))
      .selectRaw("id,parent_entry_id")
      .whereRaw("module_id=? and status='active'")
      .orderByRaw(`sort_order desc,created_at ${direction},id ${direction}`)
      .statement(moduleId),
    ...(parentTable ? [db
      .table(fromExpression(parentTable))
      .selectRaw("id")
      .whereRaw("status='active'")
      .statement()] : []),
  ]);
  const generations = new Map((versions.results as {scope_key: string; generation: string}[]).map(row => [row.scope_key, row.generation]));
  const groups = new Map<string, string[]>([["", []], ...[...generations.keys()].map(key => [key, []] as [string, string[]])]);
  for (const parent of (parents?.results ?? []) as { id: string }[]) groups.set(parent.id, []);
  for (const row of members.results as {id: string; parent_entry_id: string | null}[]) {
    groups.get("")!.push(row.id);
    if (!row.parent_entry_id) continue;
    const group = groups.get(row.parent_entry_id) ?? [];
    group.push(row.id);
    groups.set(row.parent_entry_id, group);
  }
  for (const [parentId, ids] of groups) await cache.put(listCacheKey({moduleId, parentId}), JSON.stringify({
    generation: generations.get(parentId) ?? "", direction, revision: module.revision, ids,
  }));
  return [...groups.keys()].map(parentId => listCacheKey({moduleId, parentId}));
}
