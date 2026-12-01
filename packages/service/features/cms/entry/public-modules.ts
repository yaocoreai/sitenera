import type { Database } from "@platform/capability/contracts.ts";
import { orm } from "@platform/database/builder.ts";
import { CmsNotFoundError } from "../shared.ts";
import { entityTableExistsSql } from "./entity-presence.ts";

export function publicEntryModuleRows(database: Database, columns: string) {
  return orm(database)
    .table("cms_modules")
    .selectRaw(columns)
    .whereRaw("status='active' and visibility='public' and fixed_schema_json<>'{}'")
    .whereRaw(entityTableExistsSql());
}

export async function listPublicEntryModuleKeys(database: Database) {
  const { results } = await publicEntryModuleRows(database, "key, name")
    .orderByRaw("key")
    .getResult<{ key: string; name: string }>();
  return results;
}

export async function requirePublicEntryModuleId(database: Database, key: string) {
  const module = await publicEntryModuleRows(database, "id").whereRaw("key=?", key.toLowerCase()).first<{ id: string }>();
  if (!module) throw new CmsNotFoundError("CMS module not found");
  return module.id;
}
