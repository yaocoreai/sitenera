import { fromExpression } from "@platform/database/clauses.ts";
import { orm } from "@platform/database/builder.ts";
import type { Database } from "@platform/capability/contracts.ts";
import { cmsLinkValueTypes } from "../contract/value-resource.ts";
import { parseEntityLayout } from "./entity-layout.ts";
import { decodeEntityFields } from "./entity-values.ts";
import { entityTableExistsSql } from "./entity-presence.ts";

export async function readEntryLinkTarget(database: Database, key: string, id: string) {
  const db = orm(database);
  const module = await db
    .table("cms_modules")
    .selectRaw("id,key,type,route_prefix,fixed_schema_json")
    .whereRaw(`key=? and status='active' and ${entityTableExistsSql()}`)
    .statement(key)
    .first<{
      id: string;
      key: string;
      type: string;
      route_prefix: string;
      fixed_schema_json: string;
    }>();
  if (!module) return undefined;
  const layout = parseEntityLayout(module.fixed_schema_json, module.key);
  const row = await db
    .table(fromExpression(`"${layout.table.replaceAll('"', '""')}" e`))
    .selectRaw("e.*,p.route_path")
    .joinRaw("left join cms_pages p on p.id=e.page_id and p.status='active'")
    .whereRaw("e.id=? and e.module_id=? and e.status='active'")
    .statement(id, module.id)
    .first<Record<string, unknown> & { route_path: string | null }>();
  if (!row) return undefined;
  const fields = decodeEntityFields(layout, row);
  const links = layout.fields.filter(({ field }) => cmsLinkValueTypes.some(type => type === field.type) && field.definition.visibility !== "private")
    .flatMap(({ field }) => fields[field.key] ?? []);
  return { type: module.type, route_prefix: module.route_prefix, route_path: row.route_path, links };
}
