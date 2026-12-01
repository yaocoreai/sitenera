import { fromExpression } from "@platform/database/clauses.ts";
import { orm } from "@platform/database/builder.ts";
import type { Cache, Database } from "@platform/capability/contracts.ts";
import { normalizeTranslationLocale } from "../../../common/translation/service.ts";
import { CmsNotFoundError, CmsValidationError, uuid } from "../shared.ts";
import { requireOperationalSite } from "../site/lifecycle.ts";
import { readCmsSiteLocales } from "../site/locales.ts";
import { readModuleFields, saveFixedModuleValues } from "../module/fixed-fields.ts";
import { parseModelFields } from "./fixed-config.ts";
import { saveFixedEntryValues } from "./fixed-entry-service.ts";
import type { Translation } from "../../../common/translation/contracts.ts";
import { readFixedTranslations } from "./fixed-translation-read.ts";
import { readEntityLayout } from "./entity-layout.ts";
import { decodeEntityFields } from "./entity-values.ts";
import { readEntryRows } from "./entity-lookup.ts";
import { readSiteFields, saveSiteFields } from "../site/fields.ts";
import { siteTranslatedReferencesSafe } from "../site/site-field-snapshot.ts";
import { cmsSiteOwnerId } from "../site/document.ts";

export type FixedValueOwner = "site" | "siteModule" | "siteModuleEntry";

export async function readFixedOwnerValues(database: Database, input: Readonly<{ ownerType: FixedValueOwner; ownerId: string; locale?: string }>, translation?: Translation, cache?: Cache) {
  if (input.ownerType !== "site" && input.ownerType !== "siteModule" && input.ownerType !== "siteModuleEntry") throw new CmsValidationError("Invalid CMS field owner");
  const ownerId = input.ownerType === "site" ? input.ownerId : uuid(input.ownerId, "ownerId");
  if (input.ownerType === "site" && ownerId !== cmsSiteOwnerId) throw new CmsValidationError("Invalid CMS site field owner");
  await requireOperationalSite(database);
  const site = await readCmsSiteLocales(database);
  if (!site) throw new CmsNotFoundError("CMS site not found");
  let locale: string;
  try { locale = normalizeTranslationLocale(input.locale ?? site.defaultLocale); } catch { throw new CmsValidationError("Invalid CMS locale"); }
  if (!site.supportedLocales.some((value) => value.toLowerCase() === locale)) throw new CmsValidationError("CMS locale is not supported");
  const translated = locale !== site.defaultLocale.toLowerCase();
  if (input.ownerType === "site") {
    const saved = await readSiteFields(database, cache);
    if (!saved) throw new CmsNotFoundError("CMS site fields not found");
    const fields = saved.snapshot.fields;
    if (!translated || !translation) return { revision: saved.revision, fields };
    const values = await readFixedTranslations(translation, saved.snapshot.schema, "site", new Map([[ownerId, { ...fields }]]), locale,
      { acceptOverlay: (_id, value) => siteTranslatedReferencesSafe(saved.snapshot, value) });
    return { revision: saved.revision, fields: values.items.get(ownerId) ?? fields };
  }
  if (input.ownerType === "siteModule") {
    const db = orm(database);
    const module = await db
      .table("cms_modules")
      .select("key", "revision", "fixed_schema_json")
      .where("id", ownerId)
      .first<{ key: string; revision: number; fixed_schema_json: string }>();
    if (!module) throw new CmsNotFoundError("CMS module not found");
    const fields = await readModuleFields(database, ownerId);
    const schema = translated && translation && module.fixed_schema_json !== "{}" ? parseModelFields(module.fixed_schema_json, module.key, "module") : undefined;
    if (translated && schema && translation) {
      const values = await readFixedTranslations(translation, schema, "siteModule", new Map([[ownerId, fields]]), locale);
      return { revision: Number(module.revision), fields: values.items.get(ownerId) ?? fields };
    }
    return { revision: Number(module.revision), fields };
  }
  const entry = (await readEntryRows(database, [ownerId])).get(ownerId) as { revision: number; module_id: string } | undefined;
  if (!entry) throw new CmsNotFoundError("CMS entry not found");
  const db = orm(database);
  const module = await db.table("cms_modules").select("key", "fixed_schema_json").where("id", entry.module_id)
    .first<{ key: string; fixed_schema_json: string }>();
  if (module?.fixed_schema_json && module.fixed_schema_json !== "{}") {
    const layout = await readEntityLayout(database, entry.module_id, {
      key: module.key, entry: parseModelFields(module.fixed_schema_json, module.key, "entry"),
    });
    if (!layout) return { revision: Number(entry.revision), fields: {} };
    const row = await db
      .table(fromExpression(`"${layout.table.replaceAll('"', '""')}"`))
      .selectRaw("*")
      .whereRaw("id=?")
      .statement(ownerId)
      .first<Record<string, unknown>>();
    if (!row) return { revision: Number(entry.revision), fields: {} };
    const source = new Map([[ownerId, decodeEntityFields(layout, row)]]);
    const values = translated && translation ? (await readFixedTranslations(translation, layout.schema, "siteModuleEntry", source, locale, { sourceReady: new Map([[ownerId, row.translation_generation === row.translation_applied]]) })).items : source;
    return { revision: Number(row.revision), fields: values.get(ownerId) ?? {} };
  }
  return { revision: Number(entry.revision), fields: {} };
}

export async function saveFixedOwnerValues(database: Database, input: Readonly<{ ownerType: FixedValueOwner; ownerId: string; expectedRevision: number; values: unknown }>, cache?: Cache) {
  if (input.ownerType !== "site" && input.ownerType !== "siteModule" && input.ownerType !== "siteModuleEntry") throw new CmsValidationError("Invalid CMS field owner");
  if (!input.values || typeof input.values !== "object" || Array.isArray(input.values)) throw new CmsValidationError("CMS fields must be an object");
  const values = input.values as Record<string, unknown>;
  if (input.ownerType === "site") {
    if (input.ownerId !== cmsSiteOwnerId) throw new CmsValidationError("Invalid CMS site field owner");
    return saveSiteFields(database, { expectedRevision: input.expectedRevision, values }, cache);
  }
  return input.ownerType === "siteModule"
    ? saveFixedModuleValues(database, { moduleId: input.ownerId, expectedRevision: input.expectedRevision, values })
    : saveFixedEntryValues(database, { entryId: input.ownerId, expectedRevision: input.expectedRevision, values });
}
