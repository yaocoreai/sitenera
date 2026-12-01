import { ownFieldValue } from "../value/field-value.ts";
import type { Cache, Database } from "@platform/capability/contracts.ts";
import type { JsonValue } from "@platform/schema/index.ts";
import { createQueryMemo, readQueryMemo, withQueryMemo } from "@platform/service/query-memo.ts";
import { parseModelFields } from "../entry/fixed-config.ts";
import type { ModelFields } from "../entry/model-fields.ts";
import type { FieldOwner, FieldRow, LoadedEntryFields, TranslationHost } from "./fields.ts";
import type { Translation } from "../../../common/translation/contracts.ts";
import { readFixedTranslations } from "../entry/fixed-translation-read.ts";
import { entryStorageFromRow } from "../entry/entity-layout.ts";
import { readEntityFields } from "../entry/entity-values.ts";
import { createModuleCatalogReader } from "../module/service.ts";
import { readSiteFields } from "../site/fields.ts";
import { siteTranslatedReferencesSafe, type SiteFieldsSnapshot } from "../site/site-field-snapshot.ts";

export type FixedPageField = Readonly<{
  ownerType: "site" | "siteModule" | "siteModuleEntry";
  schema: ModelFields;
  sourceFields?: Readonly<Record<string, unknown>>;
  sourceReady?: boolean;
  siteSnapshot?: SiteFieldsSnapshot;
}>;

export async function readFixedPageFields(database: Database, owners: readonly FieldOwner[], cache?: Cache, loadedEntries?: ReadonlyMap<string, LoadedEntryFields>, moduleCatalog = createModuleCatalogReader(database, cache)) {
  const candidates = owners.filter((owner) => owner.scope !== "site");
  const siteOwners = owners.filter((owner) => owner.scope === "site");
  const site = siteOwners.length ? await readSiteFields(database, cache) : undefined;
  const fields: FieldRow[] = [];
  if (site) for (const owner of siteOwners) {
    addFields(fields, owner, site.snapshot.schema, site.snapshot.fields, { ownerType: "site", schema: site.snapshot.schema, sourceFields: site.snapshot.fields, siteSnapshot: site.snapshot });
  }
  if (!candidates.length) return fields;
  const modules = new Map((await moduleCatalog()).map((module) => [module.id, module]));
  const groups = new Map<string, FieldOwner[]>();
  for (const owner of candidates) groups.set(owner.moduleId, [...(groups.get(owner.moduleId) ?? []), owner]);
  for (const [moduleId, group] of groups) {
    const cached = modules.get(moduleId);
    const module = cached ? { key: cached.key, fixed_schema_json: cached.fixedSchemaJson, entity_active: cached.entityActive ? 1 : 0 } : undefined;
    if (!module?.fixed_schema_json || module.fixed_schema_json === "{}") continue;
    const entries = group.filter(owner => owner.scope === "entry" || owner.scope === "parentEntry");
    if (entries.length && module.entity_active) {
      const storage = entryStorageFromRow(module)!;
      const schema = storage.layout.schema;
      const pending = entries.filter((owner) => !loadedEntries?.has(owner.ownerId));
      for (const owner of entries) {
        const loaded = loadedEntries?.get(owner.ownerId);
        if (!loaded) continue;
        addFields(fields, owner, schema, loaded.fields, { ownerType: "siteModuleEntry", schema, sourceFields: loaded.fields, sourceReady: loaded.sourceReady });
      }
      if (pending.length) {
        const values = await readEntityFields(database, storage.layout, pending.map((owner) => owner.ownerId));
        for (const owner of pending) {
          const sourceFields = values.items.get(owner.ownerId) ?? {};
          addFields(fields, owner, schema, sourceFields, { ownerType: "siteModuleEntry", schema, sourceFields, sourceReady: values.sourceReady.get(owner.ownerId) });
        }
      }
    }
    const moduleOwners = group.filter(item => item.scope === "module" || item.scope === "parentModule");
    if (!moduleOwners.length) continue;
    const schema = parseModelFields(module.fixed_schema_json, module.key, "module");
    const sourceFields = moduleProperties(cached?.propertiesJson ?? "{}");
    for (const owner of moduleOwners) {
      addFields(fields, owner, schema, sourceFields, { ownerType: "siteModule", schema, sourceFields });
    }
  }
  return fields;
}

function moduleProperties(raw: string): Record<string, JsonValue> {
  let fields: unknown;
  try { fields = JSON.parse(raw); } catch { throw new Error("Invalid CMS module fields"); }
  if (!fields || typeof fields !== "object" || Array.isArray(fields)) throw new Error("Invalid CMS module fields");
  return fields as Record<string, JsonValue>;
}

function addFields(output: FieldRow[], owner: FieldOwner, schema: ModelFields, values: Readonly<Record<string, unknown>>, fixed: FixedPageField) {
  for (const field of schema.fields) {
    const value = ownFieldValue(values, field.key);
    if (field.definition.visibility === "private" || value == null) continue;
    output.push({ scope: owner.scope, ownerId: owner.ownerId, key: field.key, fieldType: field.type,
      localized: field.locale, source: value as JsonValue, value: value as JsonValue, fixed });
  }
}

export async function overlayFixedPageFields(database: Database, host: TranslationHost, locale: string, fields: FieldRow[], translation?: Translation) {
  const modules = new Map<string, FieldRow[]>();
  const entries = new Map<FixedPageField["schema"], FieldRow[]>();
  for (const field of fields) {
    if (field.fixed.ownerType === "siteModule" || field.fixed.ownerType === "site") modules.set(`${field.fixed.ownerType}:${field.ownerId}`, [...(modules.get(`${field.fixed.ownerType}:${field.ownerId}`) ?? []), field]);
    else entries.set(field.fixed.schema, [...(entries.get(field.fixed.schema) ?? []), field]);
  }
  const localizeModule = async (group: FieldRow[]) => {
    const first = group[0]!;
    const fixed = first.fixed!;
    if (fixed.sourceFields) {
      const translated = await readFixedTranslations(translation, fixed.schema, fixed.ownerType === "site" ? "site" : "siteModule", new Map([[first.ownerId, { ...fixed.sourceFields }]]), locale,
        {
          publicOnly: true,
          ...(fixed.siteSnapshot ? { acceptOverlay: (_id, value) => siteTranslatedReferencesSafe(fixed.siteSnapshot!, value) } : {}),
        });
      for (const field of group) field.value = (ownFieldValue(translated.items.get(first.ownerId), field.key) ?? field.source) as JsonValue;
      return translated.states.get(first.ownerId)?.complete === true;
    }
    return !group.some(field => field.localized);
  };
  const localizeEntries = async ([schema, group]: [ModelFields, FieldRow[]]) => {
    const ids = [...new Set(group.map((field) => field.ownerId))];
    if (group.every((field) => field.fixed?.sourceFields)) {
      const sources = new Map<string, Record<string, unknown>>();
      const sourceReady = new Map<string, boolean>();
      for (const field of group) {
        if (sources.has(field.ownerId)) continue;
        sources.set(field.ownerId, { ...field.fixed!.sourceFields! });
        sourceReady.set(field.ownerId, field.fixed!.sourceReady !== false);
      }
      const translated = await readFixedTranslations(translation, schema, "siteModuleEntry", sources, locale, { sourceReady, publicOnly: true });
      for (const field of group) field.value = (ownFieldValue(translated.items.get(field.ownerId), field.key) ?? field.source) as JsonValue;
      return ids.every(id => translated.states.get(id)?.complete === true);
    }
    return !group.some(field => field.localized);
  };
  const localize = async () => {
    const results = await Promise.all([
      ...Array.from(modules.values(), localizeModule),
      ...Array.from(entries, localizeEntries),
    ]);
    return results.every(Boolean);
  };
  return readQueryMemo() ? localize() : withQueryMemo(createQueryMemo(), localize);
}
