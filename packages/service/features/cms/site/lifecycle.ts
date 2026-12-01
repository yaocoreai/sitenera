import { fromExpression } from "@platform/database/clauses.ts";
import { orm } from "@platform/database/builder.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { Config } from "../../../common/config/contracts.ts";
import { CmsNotFoundError } from "../shared.ts";
import { cmsConfigFrom, readSiteRecord } from "./document.ts";

export async function requireOperationalSite(database: Database, _siteId?: unknown, config?: Config) {
  const site = await readSiteRecord(config ?? cmsConfigFrom(database));
  if (!site) throw new CmsNotFoundError("CMS Site not found");
  return site;
}

export async function requireOperationalOwner(database: Database, table: string, id: string, config?: Config) {
  if (!/^[a-z][a-z0-9_]*$/.test(table)) throw new CmsNotFoundError("CMS resource not found");
  const db = orm(database);
  const row = await db
    .table(fromExpression(table))
    .selectRaw("id")
    .whereRaw("id=?")
    .statement(id)
    .first<{ id: string }>();
  if (!row) throw new CmsNotFoundError("CMS resource not found");
  await requireOperationalSite(database, undefined, config);
  return row.id;
}
