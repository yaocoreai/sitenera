import { fromExpression } from "@platform/database/clauses.ts";
import { orm } from "@platform/database/builder.ts";
import type { Database } from "@platform/capability/contracts.ts";
import { cmsReferenceIsAsset, parseCmsReference } from "../value/index.ts";
import { CmsConflictError, CmsNotFoundError, CmsValidationError, status } from "../shared.ts";
import { assertNavigableLinkTargets } from "../asset/service.ts";
import { assetValueNames } from "../asset/values.ts";
import { cmsFieldType } from "../type-registry.ts";
import { type FieldValueReference } from "./structured-references.ts";
const assetReferenceTypes = new Set<string>(assetValueNames);

async function assertActiveAssets(database: Database, siteId: string, ids: readonly string[]) {
  const unique = [...new Set(ids)];
  if (!unique.length) return;
  const db = orm(database);
  const rows = await db
    .table("cms_asset_resource_extensions")
    .select("id", "status")
    .whereIn("id", unique)
    .getResult<{ id: string; status: string }>();
  const found = new Map(rows.results.map((row) => [row.id, row.status]));
  for (const id of unique) {
    const status = found.get(id);
    if (!status) throw new CmsNotFoundError("Referenced CMS Asset extension not found");
    if (status !== "active") throw new CmsConflictError("Referenced CMS Asset extension is inactive");
  }
}

const projectedReferenceChecks = {
  file: "provider",
  image: "provider",
  audio: "provider",
  video: "provider",
  module: "module",
  link: "skip",
} as const;

function projectedReferenceCheck(resourceType: string) {
  return Object.hasOwn(projectedReferenceChecks, resourceType)
    ? projectedReferenceChecks[resourceType as keyof typeof projectedReferenceChecks]
    : "provider";
}

export async function validateProjectedReferences(
  db: Database,
  siteId: string,
  references: readonly FieldValueReference[],
) {
  const groups = new Map<string, string[]>();
  const linkTargets = references.flatMap((reference) =>
    reference.linkTarget && reference.referenceKey && cmsReferenceIsAsset(reference.referenceKey)
      ? [{ reference: reference.referenceKey, id: reference.resourceId }]
      : [],
  );
  for (let offset = 0; offset < linkTargets.length; offset += 80) {
    await assertNavigableLinkTargets(db, linkTargets.slice(offset, offset + 80));
  }
  for (const reference of references) {
    if (projectedReferenceCheck(reference.resourceType) !== "provider") continue;
    const provider = cmsFieldType(reference.resourceType);
    if (!provider.reference) continue;
    const ids = groups.get(provider.name) ?? [];
    ids.push(reference.resourceId);
    groups.set(provider.name, ids);
  }
  for (const [type, ids] of groups) {
    for (let offset = 0; offset < ids.length; offset += 80) {
      const chunk = ids.slice(offset, offset + 80);
      await cmsFieldType(type).reference?.list(db, siteId, chunk);
      if (assetReferenceTypes.has(type)) await assertActiveAssets(db, siteId, chunk);
    }
  }

  const moduleReferences = references.filter((reference) => projectedReferenceCheck(reference.resourceType) === "module");
  if (!moduleReferences.length) return;
  if (moduleReferences.some((reference) => !reference.referenceKey))
    throw new CmsValidationError("Nested Module reference requires a target key");
  const moduleKeys = moduleReferences.map((reference) => {
    const parsed = parseCmsReference(reference.referenceKey!);
    if (!parsed || parsed.kind !== "module")
      throw new CmsValidationError("Nested Module reference key is invalid");
    return parsed.moduleKey;
  });
  const keys = [...new Set(moduleKeys)];
  const moduleRows = await loadRowsByKeys<{ id: string; key: string }>(db, "cms_modules", siteId, keys);
  const moduleIds = new Map(moduleRows.map((row) => [row.key, row.id]));
  if (keys.some((key) => !moduleIds.has(key))) throw new CmsNotFoundError("Referenced CMS Module not found");
  const byModule = new Map<string, string[]>();
  moduleReferences.forEach((reference, index) => {
    const moduleId = moduleIds.get(moduleKeys[index]!);
    if (!moduleId) return;
    const ids = byModule.get(moduleId) ?? [];
    ids.push(reference.resourceId);
    byModule.set(moduleId, ids);
  });
  const lookup = cmsFieldType("module").reference;
  for (const [moduleId, ids] of byModule) {
    for (let offset = 0; offset < ids.length; offset += 80) {
      await lookup?.list(db, siteId, ids.slice(offset, offset + 80), moduleId);
    }
  }
}

async function loadRowsByKeys<T extends { id: string; key: string }>(db: Database, table: string, siteId: string, keys: readonly string[]): Promise<T[]> {
  const output: T[] = [];
  for (let offset = 0; offset < keys.length; offset += 100) {
    const batch = keys.slice(offset, offset + 100);
    const queries = orm(db);
    const rows = await queries
      .table(fromExpression(table))
      .selectRaw("id,key")
      .whereRaw(`status='active' and key in (${batch.map(() => "?").join(",")})`)
      .statement(...batch)
      .all<T>();
    output.push(...rows.results);
  }
  return output;
}
