import type { Cache, Database } from "@platform/capability/contracts.ts";
import type { Translation } from "../../../common/translation/contracts.ts";
import { entryStorageFromRow } from "../entry/entity-layout.ts";
import { fixedTranslationSource } from "../entry/fixed-translation.ts";
import { readFixedTranslations } from "../entry/fixed-translation-read.ts";
import type { CachedModule, ModuleCatalogReader } from "../module/service.ts";
import { readModuleEntryRecords, readPageRecords, type CachedEntry } from "./record-cache.ts";

export type PageAncestor = Readonly<{ id: string; title: string; path: string }>;

export async function readPageAncestors(
  database: Database,
  cache: Cache | undefined,
  translation: Translation | undefined,
  locale: string,
  defaultLocale: string,
  catalog: ModuleCatalogReader,
  entryId: string,
  directParent: CachedEntry | null,
  directParentPath: string,
) {
  if (!directParent) return { items: [], complete: true };
  const catalogRows = await catalog();
  const modules = new Map(catalogRows.map(module => [module.key, module]));
  const byId = new Map(catalogRows.map(module => [module.id, module]));
  const chain: { entry: CachedEntry; module: CachedModule }[] = [];
  const seen = new Set([entryId]);
  let entry: CachedEntry | undefined = directParent;
  while (entry && entry.status === "active" && !seen.has(entry.id)) {
    const module = byId.get(entry.moduleId);
    if (!module || module.status !== "active" || module.visibility !== "public") break;
    seen.add(entry.id);
    chain.push({ entry, module });
    const parentModule = module.parentKey ? modules.get(module.parentKey) : undefined;
    const parentId: string | null = entry.parentEntryId;
    if (!parentModule || !parentId || seen.has(parentId)) break;
    entry = (await readModuleEntryRecords(database, cache, parentModule, [parentId])).get(parentId) ?? undefined;
  }

  const groups = Map.groupBy(chain, ({ module }) => module);
  const titles = new Map<string, string>();
  const translations = Promise.all([...groups].map(async ([module, rows]) => {
    const schema = entryStorageFromRow({ key: module.key, fixed_schema_json: module.fixedSchemaJson, entity_active: module.entityActive ? 1 : 0 })?.layout.schema;
    if (!schema) return true;
    const fields = schema.fields.filter(field => field.definition.visibility !== "private");
    const title = fields.find(field => field.definition.summary === "title");
    const fallback = fields.find(field => field.key === "title");
    const titleFields = fields.filter(field => field === title || field === fallback);
    const titleSchema = titleFields.length === schema.fields.length ? schema : { fields: titleFields };
    const sources = new Map(rows.map(({ entry }) => [entry.id, { ...entry.fields }]));
    const localized = locale !== defaultLocale && (title?.locale || fallback?.locale);
    const localizedRows = localized && translation
      ? await readFixedTranslations(translation, titleSchema, "siteModuleEntry", sources, locale, {
          partialSource: titleSchema !== schema,
          sourceReady: new Map(rows.map(({ entry }) => [entry.id, entry.sourceReady])),
          publicOnly: true,
        })
      : undefined;
    for (const [id, source] of sources) {
      const values = localizedRows?.items.get(id) ?? source;
      const readTitle = (key: string | undefined) => key && typeof values[key] === "string" ? values[key].trim() : "";
      titles.set(id, readTitle(title?.key) || readTitle(fallback?.key));
    }
    if (!localized) return true;
    if (localizedRows) return [...localizedRows.states.values()].every(state => state.complete);
    return [...sources.values()].every(source => !Object.keys(fixedTranslationSource(titleSchema, source)).length);
  }));
  const pageIds = chain.flatMap(({ entry }) => entry.id !== directParent.id && entry.pageId ? [entry.pageId] : []);
  const [translationsComplete, pages] = await Promise.all([translations, readPageRecords(database, cache, pageIds)]);
  const items = chain.reverse().map(({ entry }) => {
    const page = entry.pageId ? pages.get(entry.pageId) : null;
    const path = entry.id === directParent.id ? directParentPath : page?.status === "active" ? page.routePath : "";
    return { id: entry.id, title: titles.get(entry.id) ?? "", path };
  });
  return { items, complete: translationsComplete.every(Boolean) };
}
