import { schema } from "@platform/database/schema.ts";
import { orm } from "@platform/database/builder.ts";
import { cmsFieldType } from "../type-registry.ts";
import type { ModelField, ModelFields } from "./model-fields.ts";
import { parseModelFields } from "./fixed-config.ts";
import { entityTableExistsSql } from "./entity-presence.ts";
import { treeEntryOrderIndexes, type TreeEntryOrderDirection } from "./tree-order-index.ts";
import type { Database } from "@platform/capability/contracts.ts";

const baseColumns = 14;
const d1ColumnLimit = 100;

export type EntityField = Readonly<{ field: ModelField; column: string }>;
export type EntityLayout = Readonly<{ moduleKey: string; table: string; schema: ModelFields; fields: readonly EntityField[] }>;
export const entryDefinitionsMatchSql = "json_extract(fixed_schema_json,'$.entryProperties')=(select json_extract(expected.definition,'$') from (select ? as definition) expected)";

export function compileEntityLayout(schema: { key: string; entry: ModelFields }): EntityLayout {
  if (schema.entry.fields.length + baseColumns > d1ColumnLimit) throw new Error(`CMS entity ${schema.key} exceeds the limit of ${d1ColumnLimit - baseColumns} top-level fields`);
  return { moduleKey: schema.key, table: `cms_entry_${schema.key}`, schema: schema.entry, fields: schema.entry.fields.map((field) => ({ field, column: field.column })) };
}

export function parseEntityLayout(json: string, key: string): EntityLayout {
  return compileEntityLayout({ key, entry: parseModelFields(json, key, "entry") });
}

export async function readEntryStorage(database: Database, moduleId: string) {
  const db = orm(database);
  const module = await db
    .table("cms_modules")
    .selectRaw(`key,fixed_schema_json,${entityTableExistsSql()} as entity_active`)
    .whereRaw("id=?")
    .statement(moduleId)
    .first<{ key: string; fixed_schema_json: string; entity_active: number }>();
  return entryStorageFromRow(module);
}

export function entryStorageFromRow(module: { key: string; fixed_schema_json: string; entity_active: number } | null) {
  if (!module?.fixed_schema_json || module.fixed_schema_json === "{}") return undefined;
  if (module.entity_active) return { kind: "entity", layout: parseEntityLayout(module.fixed_schema_json, module.key) } as const;
  return undefined;
}

export async function readEntityLayout(database: Database, moduleId: string, schema: { key: string; entry: ModelFields }): Promise<EntityLayout | undefined> {
  const db = orm(database);
  const active = await db
    .table("cms_modules")
    .selectRaw("1 as present")
    .whereRaw(
      "id=? and key=? and exists (select 1 from sqlite_master where type='table' and name='cms_entry_' || cms_modules.key)",
      moduleId,
      schema.key,
    )
    .first();
  return active ? compileEntityLayout(schema) : undefined;
}

export function entitySchema(layout: EntityLayout, treeOrder?: TreeEntryOrderDirection) {
  const commands = schema.createPhysical(layout.table, t => {
    t.string("id", 36).ascii().primary();
    t.string("module_id", 36).ascii();
    t.string("parent_entry_id", 36).ascii().nullable();
    t.string("page_id", 36).ascii().nullable();
    t.text("remark").nullable();
    t.text("create_fingerprint").nullable();
    t.integer("sort_order").default(0);
    t.string("status", 16).ascii();
    t.integer("revision").default(1);
    t.string("created_at", 64).ascii();
    t.text("updated_at");
    t.integer("translation_generation").default(0);
    t.integer("translation_applied").default(0);
    t.string("translation_attempted_at", 64).ascii().nullable();
    for (const { column, field } of layout.fields) {
      const type = cmsFieldType(field.type).column.sqlType;
      const method = { TEXT: "text", REAL: "real", INTEGER: "integer" } as const;
      t[method[type]](column).nullable();
    }
    t.index(layout.table + "_order", ["status", "sort_order", "id"], { ifNotExists: true });
    for (const direction of ["asc", "desc"] as const) {
      t.index(layout.table + "_list_" + direction, ["status", ["sort_order", "desc"], ["created_at", direction], ["id", direction]], { ifNotExists: true });
    }
    t.index(layout.table + "_parent", ["parent_entry_id", "status"], { ifNotExists: true });
    t.index(layout.table + "_translation_pending", ["translation_attempted_at", "id"], { ifNotExists: true, where: "translation_generation<>translation_applied" });
    t.index(layout.table + "_page", ["page_id"], { unique: true, ifNotExists: true });
  });
  if (treeOrder) commands.push(...treeEntryOrderIndexes(layout.moduleKey, treeOrder));
  return commands;
}

export function createEntitySql(layout: EntityLayout, treeOrder?: TreeEntryOrderDirection) {
  return entitySchema(layout, treeOrder).map(command => command.sql).join("\n");
}
