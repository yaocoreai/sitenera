import { orm } from "@platform/database/builder.ts";
import { expr } from "@platform/database/expression.ts";
import type { JsonValue } from "@platform/schema/index.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { Translation } from "../../../common/translation/contracts.ts";
import { missingTranslationSources, translationSourceIntentExists } from "../../../common/translation/service.ts";
import { ownerTranslationPrefix } from "../field/owner-translation.ts";
import { markModuleTranslationDirty } from "../entry/fixed-translation-sync.ts";
import { readPageEntries } from "../entry/entity-lookup.ts";
import { cmsSiteOwnerId, siteTranslationGroup } from "../site/document.ts";
import type { ThemeContentScope, ThemeTranslationCatalog } from "./content-translation.ts";
import { layoutDetailBase, pageDetailBase, templateDetailBase, themeContentTranslation } from "./details.ts";

import { hasTranslationText } from "../field/rich-translation.ts";
import { prepareCmsTranslationSource, readCmsTranslationStates } from "../translation-sources.ts";

type ThemeDocument = Readonly<{ id: string; key: string; scope: ThemeContentScope }>;

const documentTables = {
  layout: "cms_themes",
  template: "cms_theme_templates",
  page: "cms_pages",
} as const;

export async function registerMissingOwnerSources(database: Database) {
  const modules = await orm(database)
    .table("cms_modules")
    .selectRaw("id")
    .whereRaw("fixed_schema_json <> '{}'")
    .getResult<{ id: string }>();
  const prefix = ownerTranslationPrefix("siteModule");
  const missing = await missingTranslationSources(database, modules.results.map(({ id }) => prefix + id));
  for (const key of missing) {
    await markModuleTranslationDirty(database, key.slice(prefix.length), { settledOnly: true });
  }
}

export async function registerMissingThemeSources(
  database: Database,
  translation: Translation,
  loadCatalog: () => Promise<ThemeTranslationCatalog>,
  reconcileExisting = false,
) {
  const db = orm(database);
  const [layouts, templates, pages] = await Promise.all([
    db.table(documentTables.layout).select("id").getResult<{ id: string }>(),
    db.table(documentTables.template).select("id", "theme_id", "key").getResult<{ id: string; theme_id: string; key: string }>(),
    db.table(documentTables.page).select("id", "module_id").getResult<{ id: string; module_id: string }>(),
  ]);
  const siteId = cmsSiteOwnerId;
  const entries = await readPageEntries(database, pages.results.map(({ id, module_id }) => ({ pageId: id, moduleId: module_id })));
  const documents: ThemeDocument[] = [
    ...layouts.results.map(({ id }) => ({ id, key: layoutDetailBase(siteId, id), scope: { kind: "layout" as const } })),
    ...templates.results.map(({ id, theme_id, key }) => ({
      id, key: templateDetailBase(siteId, theme_id, id), scope: { kind: "template" as const, templateKey: key },
    })),
    ...pages.results.flatMap(({ id, module_id }) => {
      const entryId = entries.get(id);
      return entryId ? [{ id, key: pageDetailBase(siteId, module_id, entryId), scope: { kind: "page" as const } }] : [];
    }),
  ];
  const keys = documents.map(({ key }) => key);
  const managed = await readCmsTranslationStates(database, keys);
  const missing = new Set(await missingTranslationSources(database, keys.filter(key => !managed.has(key))));
  if (!missing.size && (!reconcileExisting || managed.size === keys.length)) return;
  const catalog = await loadCatalog();
  const failures: Error[] = [];
  for (const [kind, table] of Object.entries(documentTables)) {
    const candidates = documents.filter(({ key, scope }) => scope.kind === kind && !managed.has(key) && (reconcileExisting || missing.has(key)));
    for (let offset = 0; offset < candidates.length; offset += 80) {
      const chunk = candidates.slice(offset, offset + 80);
      const rows = await db.table(table).select("id", "content_json")
        .whereIn("id", chunk.map(({ id }) => id))
        .getResult<{ id: string; content_json: string }>();
      const content = new Map(rows.results.map(({ id, content_json }) => [id, content_json]));
      for (const { id, key, scope } of chunk) {
        const raw = content.get(id);
        if (raw === undefined) continue;
        try {
          if (missing.has(key)) {
            await submitProjected(database, translation, id, key, raw, catalog, scope);
          } else {
            const owner = scope.kind === "layout" ? "layout" : scope.kind === "template" ? "template" : "page";
            await prepareCmsTranslationSource(database, { key, owner, id, revision: 0 }, { historicalContent: raw }).run();
          }
        } catch (error) {
          failures.push(new Error(key + ": " + (error instanceof Error ? error.message : String(error)), { cause: error }));
        }
      }
    }
  }
  if (failures.length) {
    throw new AggregateError(failures, "Could not register theme translation sources: " + failures.map(error => error.message).join("; "));
  }
}

async function submitProjected(
  database: Database,
  translation: Translation,
  id: string,
  key: string,
  contentJson: string,
  catalog: ThemeTranslationCatalog,
  scope: ThemeContentScope,
) {
  let projected: JsonValue;
  try {
    projected = themeContentTranslation(contentJson, catalog, scope);
  } catch {
    return;
  }
  if (!hasTranslationText(projected)) {
    const owner = scope.kind === "layout" ? "layout" : scope.kind === "template" ? "template" : "page";
    await prepareCmsTranslationSource(database, { key, owner, id, revision: 0, source: {} }, { historicalContent: contentJson }).run();
    return;
  }
  const document = orm(database).table(documentTables[scope.kind]).where("id", id);
  const pending = translationSourceIntentExists(database, key);
  const guard = document.whereBinary("content_json", contentJson).where(expr.not(pending))
    .update({ content_json: expr.col("content_json") }).statement();
  if (await translation.submitIfMissing(siteTranslationGroup, key, projected, guard, { context: "Site theme content" })) return;
  const current = await document.select("content_json").first<{ content_json: string }>();
  if (current && current.content_json !== contentJson &&
      !(await readCmsTranslationStates(database, [key])).has(key) &&
      (await missingTranslationSources(database, [key])).length) {
    throw new Error("Theme document changed during translation source registration");
  }
}
