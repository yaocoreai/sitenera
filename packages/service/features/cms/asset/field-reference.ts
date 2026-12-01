import { orm } from "@platform/database/builder.ts";
import type { JsonValue } from "@platform/schema/index.ts";
import { cmsAssetReferenceAccepts, formatAssetReference, isCmsAssetType, type CmsAssetType } from "../value/index.ts";
import type { Database } from "@platform/capability/contracts.ts";
import { CmsConflictError, CmsNotFoundError } from "../shared.ts";
import type { CmsFieldReference } from "../type-declaration.ts";

export function assetReference(resourceType: CmsAssetType): CmsFieldReference {
  return {
    resourceType,
    async get(database, siteId, id) {
      const rows = await loadAssets(database, siteId, resourceType, [id]);
      return rows[0] ?? null;
    },
    async list(database, siteId, ids) {
      return loadAssets(database, siteId, resourceType, ids);
    },
  };
}

async function loadAssets(
  database: Database,
  siteId: string,
  resourceType: CmsAssetType,
  ids: readonly string[],
): Promise<readonly JsonValue[]> {
  const unique = [...new Set(ids)];
  if (!unique.length) return [];
  const db = orm(database);
  const rows = await db
    .table("cms_asset_resource_extensions")
    .select("id", "asset_type")
    .whereIn("id", unique)
    .getResult<{ id: string; asset_type: string }>();
  const found = new Map(rows.results.map((row) => [row.id, row]));
  for (const id of unique) {
    const actual = found.get(id);
    if (!actual) throw new CmsNotFoundError("Referenced CMS Asset extension not found");
    if (!cmsAssetReferenceAccepts(resourceType, actual.asset_type)) {
      throw new CmsConflictError(`Referenced CMS Asset extension must have type ${resourceType}`);
    }
  }
  const reference = formatAssetReference(resourceType);
  return unique.map((id) => ({ reference, id }));
}
