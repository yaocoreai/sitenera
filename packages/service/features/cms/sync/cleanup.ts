import { moduleKeyPattern } from "../contract/manifest-rules.ts";
import { orm } from "@platform/database/builder.ts";
import { expr } from "@platform/database/expression.ts";
import type { Cache, Database, DatabaseStatement } from "@platform/capability/contracts.ts";
import { forgetConfigRecord, isStaleConfigError, prepareConfigVersionGuard } from "../../../common/config/service.ts";
import type { Translation } from "../../../common/translation/contracts.ts";
import { parseFixedModuleSchema } from "../entry/fixed-config.ts";
import { syncEntityEntryTranslation } from "../entry/entity-translation-sync.ts";
import { syncFixedModuleTranslation } from "../entry/fixed-translation-sync.ts";
import { ownerTranslationKey } from "../field/owner-translation.ts";
import { forgetCachePrefixes, forgetSitePageDocuments } from "../page/service.ts";
import { CmsConflictError } from "../shared.ts";
import { cmsConfigFrom, cmsSiteFieldsConfigKey, cmsSiteOwnerId, cmsSyncCleanupConfigKey } from "../site/document.ts";
import { syncSiteFieldsTranslation } from "../site/fields.ts";
import { templateDetailBase } from "../theme/details.ts";
import { dropEntryFields } from "./add-entry-fields.ts";

export type ThemeStructureResources = Readonly<{ translation?: Translation; cache?: Cache }>;

type Cleanup =
  | { kind: "site"; translation: boolean }
  | { kind: "fields"; moduleId: string; moduleKey: string; columns: string[]; entryTranslation: boolean; moduleTranslation: boolean }
  | { kind: "module"; moduleId: string; moduleKey: string }
  | { kind: "template"; themeId: string; templateId: string };

type StoredCleanup = Cleanup & { needsTranslation?: boolean; needsCache?: boolean };

export async function commitSyncCleanup(database: Database, task: Cleanup, statements: readonly DatabaseStatement[], resources?: ThemeStructureResources) {
  const translates = task.kind === "site" ? task.translation
    : task.kind === "fields" ? task.entryTranslation || task.moduleTranslation
    : true;
  const record: StoredCleanup = {
    ...task,
    ...(translates && resources?.translation ? { needsTranslation: true } : {}),
    ...(resources?.cache ? { needsCache: true } : {}),
  };
  const config = cmsConfigFrom(database);
  try {
    const plan = await config.prepareSet(cmsSyncCleanupConfigKey, { value: record }, "theme-sync", 0);
    const results = await database.batch([...plan.statements, ...statements]);
    await plan.complete(results.slice(0, plan.statements.length));
    return results.slice(plan.statements.length);
  } catch (error) {
    if (isStaleConfigError(error)) throw new CmsConflictError("CMS sync cleanup is pending");
    throw error;
  }
}

function cleanupBatch(database: Database, statements: readonly DatabaseStatement[]) {
  return database.mysqlLockedBatch
    ? database.mysqlLockedBatch(cmsSyncCleanupConfigKey, () => statements)
    : database.batch(statements);
}

function dropWithCleanupGuard(database: Database, version: number, statement: DatabaseStatement) {
  const lock = orm(database).table("config_records")
    .where("key", cmsSyncCleanupConfigKey)
    .update({ version: expr.col("version") }).statement();
  return cleanupBatch(database, [lock, prepareConfigVersionGuard(database, cmsSyncCleanupConfigKey, version), statement]);
}

export async function finishSyncCleanup(database: Database, resources?: ThemeStructureResources) {
  const config = cmsConfigFrom(database);
  const record = await config.get(cmsSyncCleanupConfigKey);
  if (!record) return;
  const task = record.value as StoredCleanup;
  if ("moduleKey" in task && !moduleKeyPattern.test(task.moduleKey)) throw new Error("Invalid CMS sync cleanup module");
  const { cache, translation } = resources ?? {};
  if (task.needsTranslation && !translation) throw new CmsConflictError("CMS sync cleanup translation service is required");
  if (task.needsCache && !cache) throw new CmsConflictError("CMS sync cleanup cache is required");
  const db = orm(database);
  switch (task.kind) {
    case "site":
      if (translation && task.translation !== false) await syncSiteFieldsTranslation(database, translation, undefined, true);
      break;
    case "fields": {
      const module = await db.table("cms_modules").where("id", task.moduleId)
        .select("fixed_schema_json").first<{ fixed_schema_json: string }>();
      if (!module) {
        if (translation) await translation.clear({ key: ownerTranslationKey("siteModule", task.moduleId) });
        const replacement = await db.table("cms_modules").where("key", task.moduleKey).select("id").first();
        if (!replacement) {
          const table = `cms_entry_${task.moduleKey}`;
          const exists = await db.table("sqlite_master").selectRaw("1 as present").whereRaw("type='table' and name=?", table).first();
          if (exists) {
            if (await db.table(table).select("id").limit(1).first()) throw new CmsConflictError("CMS sync cleanup found entries without a module");
            await dropWithCleanupGuard(database, record.version, database.prepare(`drop table if exists "${table}"`));
          }
        }
        break;
      }
      const schema = parseFixedModuleSchema(module.fixed_schema_json, task.moduleKey);
      const activeColumns = new Set(schema.entry.fields.map(field => field.column));
      if (task.columns.some(column => !column.startsWith("field_"))) throw new Error("Invalid CMS sync cleanup column");
      const retired = task.columns.filter(column => !activeColumns.has(column));
      await dropEntryFields(database, `cms_entry_${task.moduleKey}`, retired, statement => dropWithCleanupGuard(database, record.version, statement));
      if (translation && task.moduleTranslation) {
        const result = await syncFixedModuleTranslation(database, translation, task.moduleId);
        if (result.retry) throw new CmsConflictError("CMS module translation changed during sync");
      }
      if (translation && task.entryTranslation) {
        const table = db.table(`cms_entry_${task.moduleKey}`);
        for (let after = ""; ;) {
          const rows = await table.selectRaw("id").whereRaw("id>? and translation_generation<>translation_applied", after)
            .orderByRaw("id").limitRaw("50").statement().all<{ id: string }>();
          for (const { id } of rows.results) {
            const result = await syncEntityEntryTranslation(database, translation, task.moduleKey, id);
            if (result.retry) throw new CmsConflictError("CMS entry translation changed during sync");
          }
          if (rows.results.length < 50) break;
          after = rows.results.at(-1)!.id;
        }
      }
      break;
    }
    case "module": {
      if (await db.table("cms_modules").where("key", task.moduleKey).select("id").first()) {
        throw new CmsConflictError("CMS sync cleanup module still exists");
      }
      const table = `cms_entry_${task.moduleKey}`;
      const exists = await db.table("sqlite_master").selectRaw("1 as present").whereRaw("type='table' and name=?", table).first();
      if (translation) {
        await translation.clear({ key: ownerTranslationKey("siteModule", task.moduleId) });
        await translation.clear({ prefix: `cms.module.${cmsSiteOwnerId}.${task.moduleId}.page.` });
        if (exists) {
          for (let after = ""; ;) {
            const rows = await db.table(table).where("id", ">", after).select("id").orderBy("id").limit(50).getResult<{ id: string }>();
            for (const { id } of rows.results) await translation.clear({ key: ownerTranslationKey("siteModuleEntry", id) });
            if (rows.results.length < 50) break;
            after = rows.results.at(-1)!.id;
          }
        }
      }
      await dropWithCleanupGuard(database, record.version, database.prepare(`drop table if exists "${table}"`));
      break;
    }
    case "template":
      if (translation) {
        await translation.clear({ prefix: templateDetailBase(cmsSiteOwnerId, task.themeId, task.templateId) });
      }
      break;
  }
  if (cache) {
    if (task.kind === "site") await forgetConfigRecord(cache, cmsSiteFieldsConfigKey);
    if (task.kind === "fields" || task.kind === "module") {
      await forgetCachePrefixes(cache, ["entry:", "entry-list:", "entry-page:", "module-list:", "page-locale:", "seo-page:", "seo-locale:", "seo-noindex:", "link:", "asset:"]);
    }
    if (task.kind === "template") await forgetCachePrefixes(cache, ["template:", "page:", "entry:", "entry-page:"]);
    await forgetSitePageDocuments(database, cache);
  }
  const done = await config.prepareDelete(cmsSyncCleanupConfigKey, "theme-sync", record.version);
  await done.complete(await cleanupBatch(database, done.statements));
}
