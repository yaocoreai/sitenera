import { orm } from "@platform/database/builder.ts";
import { isModelFieldSearchable } from "../entry/fixed-search.ts";
import type { Database } from "@platform/capability/contracts.ts";
import { cmsSiteOwnerId } from "../site/document.ts";
import { readSiteFields } from "../site/fields.ts";
import { requireOperationalSite } from "../site/lifecycle.ts";
import { parseModelFields } from "../entry/fixed-config.ts";
import type { ModelField } from "../entry/model-fields.ts";
import { cmsFieldType } from "../type-registry.ts";
import { cmsValueBehavior } from "../value/behavior.ts";

export async function listAdminDefinitions(database: Database, input: Record<string, unknown>) {
  await requireOperationalSite(database, typeof input.siteId === "string" ? input.siteId : undefined);
  const db = orm(database);
  const modules = await db
    .table("cms_modules")
    .select("id", "key", "fixed_schema_json")
    .orderBy("id")
    .getResult<{ id: string; key: string; fixed_schema_json: string }>();
  const referenceIds = new Map(modules.results.map((module) => [module.key, module.id]));
  const managedIds = new Set(modules.results.filter((module) => module.fixed_schema_json && module.fixed_schema_json !== "{}").map((module) => module.id));
  const ownerType = typeof input.ownerType === "string" ? input.ownerType : undefined;
  const ownerId = typeof input.ownerId === "string" ? input.ownerId : undefined;
  const site = (!ownerType || ownerType === "site") && (!ownerId || ownerId === cmsSiteOwnerId) ? await readSiteFields(database) : undefined;
  const fixed: ReturnType<typeof presentFixedDefinition>[] = [];
  if (!ownerType || ownerType === "siteModule") for (const module of modules.results) {
    if (!managedIds.has(module.id) || (ownerId && module.id !== ownerId)) continue;
    for (const [target, owner] of [["siteModule", "module"], ["siteModuleEntry", "entry"]] as const) {
      const { fields } = parseModelFields(module.fixed_schema_json, module.key, owner);
      fields.forEach((field, index) => fixed.push(presentFixedDefinition("siteModule", module.id, target, field, index, referenceIds)));
    }
  }
  if (site) site.snapshot.schema.fields.forEach((field, index) => fixed.push(presentFixedDefinition("site", cmsSiteOwnerId, "site", field, index, referenceIds)));
  const status = typeof input.status === "string" ? input.status : undefined;
  const key = typeof input.key === "string" ? input.key : undefined;
  const result = fixed.filter((item) => (!ownerType || item.ownerType === ownerType) && (!ownerId || item.ownerId === ownerId) && (!status || item.status === status) && (!key || item.key === key));
  result.sort((a, b) => a.ownerType.localeCompare(b.ownerType) || a.ownerId.localeCompare(b.ownerId) || a.targetType.localeCompare(b.targetType) || a.sortOrder - b.sortOrder || a.key.localeCompare(b.key));
  const offset = Number(input.offset ?? 0), limit = Number(input.limit ?? 20);
  return { items: result.slice(offset, offset + limit), total: result.length };
}

function presentFixedDefinition(ownerType: "site" | "siteModule", ownerId: string, targetType: "site" | "siteModule" | "siteModuleEntry", field: ModelField, sortOrder: number, references: ReadonlyMap<string, string>) {
  const provider = cmsFieldType(field.type);
  const behavior = cmsValueBehavior(field.type);
  const filterable = provider.operators.some((operator) => operator !== "exists");
  return {
    id: `${ownerId}_${targetType}_${field.key}`, siteId: cmsSiteOwnerId, ownerType, ownerId, targetType,
    key: field.key, label: field.definition.label ?? field.key, description: typeof field.definition.description === "string" ? field.definition.description : null,
    type: field.type, storageType: provider.storage, referenceModuleId: field.reference ? references.get(field.reference) ?? null : null,
    queryOperators: [...provider.operators], validation: behavior?.hasSchema || behavior?.optionSchema ? field.definition : null,
    presentation: field.definition.summary === "title" || field.definition.summary === "image" ? { summary: field.definition.summary } : null,
    required: field.definition.required === true, repeatable: provider.many, searchable: isModelFieldSearchable(field),
    indexed: filterable && (provider.storage === "real" || provider.storage === "integer" || provider.storage === "boolean" || provider.storage === "refId"), filterable, sortable: provider.sortable, aggregatable: provider.aggregatable,
    localized: field.locale, displayName: field.definition.summary === "title", sortOrder, status: "active", visibility: field.definition.visibility === "private" ? "private" : "public",
  };
}
