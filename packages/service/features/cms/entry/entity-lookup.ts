import { unionAll } from "@platform/database/clauses.ts";
import { fromExpression } from "@platform/database/clauses.ts";
import { orm } from "@platform/database/builder.ts";
import { entityTableExistsSql } from "@service/features/cms/entry/entity-presence.ts";
import type { Database } from "@platform/capability/contracts.ts";
import { maxCompoundSelectTerms, maxEntityReadBatchStatements } from "../../../common/database/limits.ts";
import { decodeEntityFields } from "./entity-values.ts";
import type { EntityLayout } from "./entity-layout.ts";

export type EntityLocation = Readonly<{ id: string; moduleId: string; moduleKey: string }>;
function identifier(value: string) { return `"${value.replaceAll('"', '""')}"`; }

function tableForKnownModule(module: Readonly<{ key: string; entityActive: boolean }>) {
  if (!/^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/.test(module.key)) throw new Error("Invalid CMS entity module key");
  if (!module.entityActive) return undefined;
  const name = `cms_entry_${module.key}`;
  return { name, quoted: identifier(name), entity: true as const };
}

export async function entryTableForModule(database: Database, moduleId: string) {
  const db = orm(database);
  const module = await db
    .table("cms_modules")
    .selectRaw(`key,${entityTableExistsSql()} as entity_active`)
    .whereRaw("id=?")
    .statement(moduleId)
    .first<{ key: string; entity_active: number }>();
  if (!module) return undefined;
  if (!/^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/.test(module.key)) throw new Error("Invalid CMS entity module key");
  if (!module.entity_active) return undefined;
  const name = `cms_entry_${module.key}`;
  return { name, quoted: identifier(name), entity: true };
}

export type EntryFieldRow = Readonly<{
  id: string;
  module_id: string;
  page_id: string | null;
  parent_entry_id: string | null;
  status: string;
  revision: number;
  remark: string | null;
  sortOrder: number;
  createdAt: string;
  fields: Record<string, unknown>;
  sourceReady: boolean;
  refRoutePath?: string | null;
}>;

export async function readEntryFieldsForPage(database: Database, layout: EntityLayout, moduleId: string, pageId: string) {
  const db = orm(database);
  const row = await db
    .table(fromExpression(identifier(layout.table)))
    .selectRaw(entryFieldColumns(layout))
    .whereRaw("page_id=? and module_id=?")
    .limitRaw("1")
    .statement(pageId, moduleId)
    .first<Record<string, unknown>>();
  return row ? entryFieldRow(layout, row) : undefined;
}

export async function readEntryFieldsByIds(database: Database, layout: EntityLayout, moduleId: string, entryIds: readonly string[], includeRoutePaths = false) {
  const found = new Map<string, EntryFieldRow>();
  for (const statement of entryFieldsByIdsStatements(database, layout, moduleId, entryIds, includeRoutePaths)) {
    const { results } = await statement.all<Record<string, unknown>>();
    addEntryFieldRows(found, layout, results);
  }
  return found;
}

function* entryFieldsByIdsStatements(database: Database, layout: EntityLayout, moduleId: string, entryIds: readonly string[], includeRoutePaths: boolean) {
  const table = identifier(layout.table);
  const columns = entryFieldColumns(layout) + (includeRoutePaths
    ? `,(select p.route_path from cms_pages p where p.id=${table}.page_id) as ref_route_path`
    : "");
  for (let offset = 0; offset < entryIds.length; offset += 99) {
    const chunk = entryIds.slice(offset, offset + 99);
    yield orm(database)
      .table(fromExpression(table))
      .selectRaw(columns)
      .whereRaw(`module_id=? and id in (${chunk.map(() => "?").join(",")})`)
      .statement(moduleId, ...chunk);
  }
}

function addEntryFieldRows(found: Map<string, EntryFieldRow>, layout: EntityLayout, rows: readonly Record<string, unknown>[]) {
  for (const row of rows) {
    const entry = entryFieldRow(layout, row);
    found.set(entry.id, entry);
  }
}

export async function readEntryFieldsByGroups(database: Database, groups: readonly { layout: EntityLayout; moduleId: string; ids: readonly string[] }[], includeRoutePaths = false) {
  if (database.dialect !== "sqlite" || groups.length < 2) {
    return Promise.all(groups.map(async ({ layout, moduleId, ids }) => ({ layout, rows: await readEntryFieldsByIds(database, layout, moduleId, ids, includeRoutePaths) })));
  }
  const loaded = groups.map(({ layout }) => ({ layout, rows: new Map<string, EntryFieldRow>() }));
  const plans = groups.flatMap(({ layout, moduleId, ids }, index) =>
    [...entryFieldsByIdsStatements(database, layout, moduleId, ids, includeRoutePaths)].map(statement => ({ statement, destination: loaded[index]! })));
  for (let offset = 0; offset < plans.length; offset += maxEntityReadBatchStatements) {
    const batch = plans.slice(offset, offset + maxEntityReadBatchStatements);
    const results = await database.batch(batch.map(({ statement }) => statement));
    for (const [index, { destination }] of batch.entries()) {
      const rows = (results[index]?.results ?? []) as readonly Record<string, unknown>[];
      addEntryFieldRows(destination.rows, destination.layout, rows);
    }
  }
  return loaded;
}

export async function readEntryFieldsById(database: Database, layouts: readonly Readonly<{ moduleId: string; layout: EntityLayout }>[], entryId: string) {
  const found: EntryFieldRow[] = [];
  for (let offset = 0; offset < layouts.length; offset += maxEntityReadBatchStatements) {
    const chunk = layouts.slice(offset, offset + maxEntityReadBatchStatements);
    const batches = await database.batch(chunk.map(({ layout }) => orm(database)
      .table(fromExpression(identifier(layout.table)))
      .selectRaw(entryFieldColumns(layout))
      .whereRaw("id=?")
      .limitRaw("1")
      .statement(entryId)));
    for (let index = 0; index < batches.length; index += 1) {
      const row = batches[index]?.results?.[0] as Record<string, unknown> | undefined;
      const layout = chunk[index]?.layout;
      if (row && layout) found.push(entryFieldRow(layout, row));
    }
  }
  if (found.length > 1) throw new Error(`Duplicate CMS entry id: ${entryId}`);
  return found[0];
}

function entryFieldColumns(layout: EntityLayout) {
  return ["id", "module_id", "page_id", "parent_entry_id", "status", "revision", "remark", "sort_order", "created_at", "translation_generation=translation_applied as source_ready", ...layout.fields.map(({ column }) => identifier(column))].join(",");
}

function entryFieldRow(layout: EntityLayout, row: Record<string, unknown>): EntryFieldRow {
  return {
    id: String(row.id),
    module_id: String(row.module_id),
    page_id: row.page_id == null ? null : String(row.page_id),
    parent_entry_id: row.parent_entry_id == null ? null : String(row.parent_entry_id),
    status: String(row.status),
    revision: Number(row.revision),
    remark: row.remark == null ? null : String(row.remark),
    sortOrder: Number(row.sort_order),
    createdAt: String(row.created_at),
    fields: decodeEntityFields(layout, row),
    sourceReady: Boolean(row.source_ready),
    ...(row.ref_route_path === undefined ? {} : { refRoutePath: row.ref_route_path === null ? null : String(row.ref_route_path) }),
  };
}

export async function readEntryForPage(database: Database, moduleId: string, pageId: string, known?: Readonly<{ key: string; entityActive: boolean }>) {
  const table = known ? tableForKnownModule(known) : await entryTableForModule(database, moduleId);
  if (!table) return undefined;
  const db = orm(database);
  return (await db
    .table(fromExpression(table.quoted))
    .selectRaw("id,module_id,page_id,parent_entry_id,status,revision")
    .whereRaw("page_id=? and module_id=?")
    .limitRaw("1")
    .statement(pageId, moduleId)
    .first<{
      id: string;
      module_id: string;
      page_id: string;
      parent_entry_id: string | null;
      status: string;
      revision: number;
    }>()) ?? undefined;
}

export async function readPageEntries(database: Database, pages: readonly Readonly<{ moduleId: string; pageId: string }>[], activeOnly = false) {
  const grouped = new Map<string, Set<string>>();
  for (const page of pages) {
    const ids = grouped.get(page.moduleId) ?? new Set<string>();
    ids.add(page.pageId);
    grouped.set(page.moduleId, ids);
  }
  const result = new Map<string, string>();
  if (!grouped.size) return result;
  const modules: { id: string; key: string; entity_active: number }[] = [];
  const ids = [...grouped.keys()];
  for (let offset = 0; offset < ids.length; offset += 500) {
    const db = orm(database);
    const rows = await db
      .table("cms_modules")
      .selectRaw(`id,key,${entityTableExistsSql()} as entity_active`)
      .whereRaw("id in (select value from json_each(?))")
      .statement(JSON.stringify(ids.slice(offset, offset + 500)))
      .all<(typeof modules)[number]>();
    modules.push(...rows.results);
  }
  const candidates = modules.filter(module => module.entity_active).map((module) => {
    if (!/^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/.test(module.key)) throw new Error("Invalid CMS entity module key");
    return { ...module, table: `cms_entry_${module.key}` };
  });
  const names = [...new Set(candidates.map((module) => module.table))];
  const available = new Set<string>();
  for (let offset = 0; offset < names.length; offset += 500) {
    const db = orm(database);
    const tables = await db
      .table("sqlite_master")
      .selectRaw("name")
      .whereRaw(
        "type='table' and name in (select value from json_each(?))",
        JSON.stringify(names.slice(offset, offset + 500)),
      )
      .getResult<{ name: string }>();
    for (const table of tables.results) available.add(table.name);
  }
  const queries: Array<{ table: string; moduleId: string; pageIds: string[] }> = [];
  for (const module of candidates) {
    if (!available.has(module.table)) continue;
    const pageIds = [...(grouped.get(module.id) ?? [])];
    for (let offset = 0; offset < pageIds.length; offset += 500) queries.push({ table: module.table, moduleId: module.id, pageIds: pageIds.slice(offset, offset + 500) });
  }
  const statements = [];
  for (let offset = 0; offset < queries.length; offset += maxCompoundSelectTerms) {
    const chunk = queries.slice(offset, offset + maxCompoundSelectTerms);
    const branches = chunk.map(query => orm(database)
      .table(query.table)
      .selectRaw("page_id,id")
      .whereRaw(
        `module_id=?${activeOnly ? " and status='active'" : ""} and page_id in (select value from json_each(?))`,
        query.moduleId,
        JSON.stringify(query.pageIds),
      ));
    statements.push(unionAll(branches).statement());
  }
  for (let offset = 0; offset < statements.length; offset += maxEntityReadBatchStatements) {
    const batches = await database.batch(statements.slice(offset, offset + maxEntityReadBatchStatements));
    for (const row of batches.flatMap((batch) => batch.results ?? []) as { page_id: string; id: string }[]) {
      if (result.has(row.page_id)) throw new Error(`Multiple CMS entries for page: ${row.page_id}`);
      result.set(row.page_id, row.id);
    }
  }
  return result;
}

export async function activeEntryPageIds(database: Database, pages: readonly Readonly<{ moduleId: string; pageId: string }>[]) {
  return new Set((await readPageEntries(database, pages, true)).keys());
}

const entityModuleKeyPattern = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/;

export function entityTableName(module: { id: string; key: string }) {
  if (!entityModuleKeyPattern.test(module.key)) throw new Error("Invalid CMS entity module key");
  return { id: module.id, key: module.key, table: `cms_entry_${module.key}` };
}

export async function listEntityTables(database: Database) {
  const db = orm(database);
  const rows = await db
    .table("cms_modules")
    .selectRaw("id,key")
    .whereRaw(entityTableExistsSql())
    .getResult<{ id: string; key: string }>();
  return rows.results.map((module) => entityTableName(module));
}

export async function findEntityEntries(database: Database, ids: readonly string[]): Promise<Map<string, EntityLocation>> {
  const found = new Map<string, EntityLocation>();
  if (!ids.length) return found;
  const selected = await listEntityTables(database);
  const moduleById = new Map(selected.map((module) => [module.id, module]));
  const unique = [...new Set(ids)];
  for (let offset = 0; offset < unique.length; offset += 100) {
    const encoded = JSON.stringify(unique.slice(offset, offset + 100));
    const statements = [];
    for (let start = 0; start < selected.length; start += maxCompoundSelectTerms) {
      const chunk = selected.slice(start, start + maxCompoundSelectTerms);
      const branches = chunk.map(module => orm(database)
        .table(module.table)
        .selectRaw("id,module_id,? as owner_key", module.key)
        .whereRaw("id in (select value from json_each(?))", encoded));
      statements.push(unionAll(branches).statement());
    }
    for (let start = 0; start < statements.length; start += maxEntityReadBatchStatements) {
      const batches = await database.batch(statements.slice(start, start + maxEntityReadBatchStatements));
      for (const entry of batches.flatMap((batch) => batch.results ?? []) as { id: string; module_id: string; owner_key: string }[]) {
        const module = moduleById.get(entry.module_id);
        if (!module || module.key !== entry.owner_key) throw new Error("CMS entry has an invalid module");
        if (found.has(entry.id)) throw new Error(`Duplicate CMS entry id: ${entry.id}`);
        found.set(entry.id, { id: entry.id, moduleId: module.id, moduleKey: module.key });
      }
    }
  }
  return found;
}

export async function readEntryRows(database: Database, ids: readonly string[]) {
  const result = new Map<string, Record<string, unknown>>();
  if (!ids.length) return result;
  const locations = await findEntityEntries(database, ids);
  const groups = new Map<string, string[]>();
  for (const location of locations.values()) groups.set(location.moduleKey, [...(groups.get(location.moduleKey) ?? []), location.id]);
  const columns = "id,module_id,parent_entry_id,page_id,remark,create_fingerprint,sort_order,status,revision,created_at,updated_at";
  for (const [key, values] of groups) for (let offset = 0; offset < values.length; offset += 100) {
    const chunk = values.slice(offset, offset + 100);
    const db = orm(database);
    const rows = await db
      .table(fromExpression(identifier(`cms_entry_${key}`)))
      .selectRaw(columns)
      .whereRaw(`id in (${chunk.map(() => "?").join(",")})`)
      .statement(...chunk)
      .all<Record<string, unknown>>();
    for (const row of rows.results) result.set(String(row.id), row);
  }
  return result;
}
