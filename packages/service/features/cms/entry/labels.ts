import { orm } from "@platform/database/builder.ts";
import { ownFieldValue } from "../value/field-value.ts";
import type { Database } from "@platform/capability/contracts.ts";
import { parseEntityLayout } from "./entity-layout.ts";
import { readEntityFields } from "./entity-values.ts";
import { entityTableExistsSql } from "./entity-presence.ts";
import { readEntryRows } from "./entity-lookup.ts";

export type CmsEntryCaption = Readonly<{ label?: string; path?: string }>;

export async function readCmsEntryLabels(database: Database, input: readonly string[]) {
  const names = new Map<string, string>();
  for (const [id, caption] of await readCmsEntryCaptions(database, input)) {
    if (caption.label) names.set(id, caption.label);
  }
  return names;
}

export async function readCmsEntryCaptions(database: Database, input: readonly string[]) {
  const ids = [...new Set(input)];
  const captions = new Map<string, { label?: string; path?: string }>();
  type ModuleRecord = { id: string; key: string; fixed_schema_json: string; entity_active: number };
  const fixedGroups = new Map<ModuleRecord, string[]>();
  if (!ids.length) return captions;
  const db = orm(database);
  const modulesExist = await db
    .table("sqlite_master")
    .selectRaw("1 as present")
    .whereRaw("type='table' and name='cms_modules'")
    .first();
  const entries = modulesExist ? await readEntryRows(database, ids) : new Map<string, Record<string, unknown>>();
  if (modulesExist) {
    const ownerIds = [...new Set([...entries.values()].map((row) => String(row.module_id)))];
    const modules = new Map<string, ModuleRecord>();
    for (let offset = 0; offset < ownerIds.length; offset += 100) {
      const chunk = ownerIds.slice(offset, offset + 100);
      const db = orm(database);
      const rows = await db
        .table("cms_modules")
        .selectRaw(`id,key,fixed_schema_json,${entityTableExistsSql()} as entity_active`)
        .whereRaw(`id in (${chunk.map(() => "?").join(",")})`)
        .statement(...chunk)
        .all<ModuleRecord>();
      for (const row of rows.results) modules.set(row.id, row);
    }
    for (const [id, entry] of entries) {
      const module = modules.get(String(entry.module_id));
      if (!module?.fixed_schema_json || module.fixed_schema_json === "{}") continue;
      const group = fixedGroups.get(module);
      if (group) group.push(id);
      else fixedGroups.set(module, [id]);
    }
  }
  for (const [module, owners] of fixedGroups) {
    const layout = module.entity_active ? parseEntityLayout(module.fixed_schema_json, module.key) : undefined;
    if (!layout) continue;
    const fields = layout.schema.fields;
    const title = fields.find(field => field.definition.summary === "title") ?? fields.find(field => field.definition.displayName === true);
    if (!title) continue;
    const values = await readEntityFields(database, layout, owners, [title.key]);
    for (const [id, fields] of values.items) {
      const value = ownFieldValue(fields, title.key);
      if (typeof value === "string" && value.trim()) captions.set(id, { label: value.trim() });
    }
  }
  const pageIds = [...new Set([...entries.values()].flatMap((row) => typeof row.page_id === "string" && row.page_id ? [row.page_id] : []))];
  const paths = new Map<string, string>();
  for (let offset = 0; offset < pageIds.length; offset += 100) {
    const chunk = pageIds.slice(offset, offset + 100);
    const db = orm(database);
    const rows = await db
      .table("cms_pages")
      .select("id", "route_path")
      .whereIn("id", chunk)
      .getResult<{ id: string; route_path: string }>();
    for (const row of rows.results) {
      if (row.route_path.startsWith("/")) paths.set(row.id, row.route_path);
    }
  }
  for (const [id, entry] of entries) {
    const pageId = entry.page_id;
    const path = typeof pageId === "string" ? paths.get(pageId) : undefined;
    if (!path) continue;
    captions.set(id, { ...captions.get(id), path });
  }
  return captions;
}
