import { preparePageSnapshotWork } from "../page/snapshot-work.ts";
import { translatePageDocuments, translatedDocument } from "../page/fields.ts";
import { fromExpression } from "@platform/database/clauses.ts";
import { orm } from "@platform/database/builder.ts";
import { expr, increment } from "@platform/database/expression.ts";
import { entityTableExistsSql } from "@service/features/cms/entry/entity-presence.ts";
import { readPageLocaleRecord } from "../page/record-cache.ts";
import type { JsonValue } from "@platform/schema/index.ts";
import { MIN_THEME_KEY_LENGTH } from "@platform/environment/theme-key.ts";
import type { ServiceMode } from "../../../common/app/context.ts";
import type { Cache, Database, DatabaseStatement } from "@platform/capability/contracts.ts";
import type { Config } from "../../../common/config/contracts.ts";
import type { Translation } from "../../../common/translation/contracts.ts";
import { isDatabaseConstraintError } from "../../../common/database/error.ts";
import { CmsConflictError, CmsNotFoundError, CmsValidationError, integer, jsonText, text, uuid } from "../shared.ts";
import { createCmsModuleService } from "../module/service.ts";
import {
  cmsConfigFrom,
  cmsSiteConfigKey,
  cmsSiteOwnerId,
  commitConfigPlans,
  readDomainsRecord,
  readSiteRecord,
  siteDocumentValue,
} from "../site/document.ts";
import { readCmsSiteLocales, type CmsSiteLocales } from "../site/locales.ts";
import { requireOperationalSite } from "../site/lifecycle.ts";
import { buildPreviewUrl, previewTicketMaxSeconds, previewTicketSeconds } from "../site/public-origin.ts";
import { cmsEditorPermissions, type CmsEditorPermission } from "@service/features/cms/contract/editor-permission.ts";
import { errorTemplateKey } from "@service/features/cms/contract/error-template.ts";
import { moduleKeyPattern } from "@service/features/cms/contract/manifest-rules.ts";
import { omitStoredParagraphValues } from "@service/features/cms/contract/stored-paragraph.ts";
import { prepareCmsTranslationRetirement, prepareCmsTranslationSource, prepareThemeTemplateTranslationRetirement } from "../translation-sources.ts";
import { layoutDetailBase, pageDetailBase, templateDetailBase, templateTranslationPrefix } from "./details.ts";
import { entryTableForModule, readEntryForPage, readPageEntries } from "../entry/entity-lookup.ts";

export { errorTemplateKey };

type TemplateRow = Readonly<{
  id: string;
  theme_id: string;
  key: string;
  name: string;
  content_json: string;
  revision: number;
  created_at: string;
  updated_at: string;
}>;

type PageDocumentRow = Readonly<{
  id: string;
  module_id: string;
  template_key: string;
  route_path: string;
  content_json: string;
  entry_id: string;
  entry_revision: number;
}>;

type ThemeRow = Readonly<{
  id: string;
  name: string;
  content_json: string;
  revision: number;
  created_at: string;
  updated_at: string;
}>;

export function createCmsThemeService(
  database: Database,
  resources: Readonly<{ translation?: Translation; config?: Config }> = {},
) {
  const config = resources.config ?? cmsConfigFrom(database);
  return {
    async list(siteIdInput: string | undefined) {
      await requireOperationalSite(database, siteIdInput);
      const db = orm(database);
      const rows = await db
        .table("cms_themes")
        .select("id", "name", "revision", "created_at", "updated_at")
        .orderBy("updated_at", "desc")
        .orderBy("id")
        .getResult<ThemeRow>();
      const items = rows.results.map(mapTheme);
      return { items, total: items.length };
    },
    async publish(themeIdInput: string) {
      const theme = await readTheme(database, themeIdInput);
      await requireOperationalSite(database, cmsSiteOwnerId, config);
      const site = await readSiteRecord(config);
      if (!site) throw new CmsConflictError("CMS site not found");
      await assertPublishedPageTemplates(database, theme.id);
      const now = new Date().toISOString();
      const next = { ...site.value, publishedThemeId: theme.id, updatedAt: now };
      const plan = await config.prepareSet(cmsSiteConfigKey, { value: siteDocumentValue(next), visibility: "private" }, "admin", site.version);
      await commitConfigPlans(database, [plan]);
      return mapTheme(theme);
    },
    async createInitial(siteIdInput: string, nameInput: string) {
      await requireOperationalSite(database, siteIdInput);
      const siteId = cmsSiteOwnerId;
      const name = initialThemeName(nameInput);
      const id = crypto.randomUUID();
      const now = new Date().toISOString();
      const contentJson = JSON.stringify({ slots: {} });
      const site = await readSiteRecord(config);
      if (!site) throw new CmsConflictError("CMS theme could not be created");
      const db = orm(database);
      const [inserted] = await database.batch([
        db.table("cms_themes")
          .insert({ id, name, content_json: contentJson, revision: 1, created_at: now, updated_at: now }).statement(),
        prepareCmsTranslationSource(database, { key: layoutDetailBase(siteId, id), owner: "layout", id, revision: 1 }),
      ]);
      if (!inserted?.rowsWritten) throw new CmsConflictError("CMS theme could not be created");
      if (!site.value.publishedThemeId) {
        const next = { ...site.value, publishedThemeId: id, updatedAt: now };
        const plan = await config.prepareSet(cmsSiteConfigKey, { value: siteDocumentValue(next), visibility: "private" }, "admin", site.version);
        await commitConfigPlans(database, [plan]);
      }
      return { id, siteId, name, revision: 1, createdAt: now, updatedAt: now };
    },
    async copy(themeIdInput: string) {
      const source = await readTheme(database, themeIdInput);
      await requireOperationalSite(database, cmsSiteOwnerId);
      const db = orm(database);
      const templates = await db
        .table("cms_theme_templates")
        .select("id", "key", "name", "content_json", "revision")
        .where("theme_id", source.id)
        .orderBy("key")
        .orderBy("id")
        .getResult<Pick<TemplateRow, "id" | "key" | "name" | "content_json" | "revision">>();
      const id = crypto.randomUUID();
      const now = new Date().toISOString();
      const name = copyThemeName(source.name);
      const copiedTemplates = templates.results.map((template) => ({ ...template, copyId: crypto.randomUUID() }));
      const [, copied] = await database.batch([
        lockThemeRecord(database, source.id),
        db.table("cms_themes").insertUsing(
          ["id", "name", "content_json", "revision", "created_at", "updated_at"],
          "select ?, ?, content_json, 1, ?, ? from cms_themes where id=? and revision=? " +
          "and (select count(*) from cms_theme_templates where theme_id=?)=? " +
          "and not exists (select 1 from cms_theme_templates where theme_id=? and id || ':' || revision not in (select value from json_each(?)))",
          id, name, now, now, source.id, source.revision, source.id, copiedTemplates.length, source.id,
          JSON.stringify(copiedTemplates.map((template) => `${template.id}:${template.revision}`)),
        ).statement(),
        prepareCmsTranslationSource(database, {
          key: layoutDetailBase(cmsSiteOwnerId, id), owner: "layout", id, revision: 1,
          copyKey: layoutDetailBase(cmsSiteOwnerId, source.id),
        }),
        ...copiedTemplates.flatMap(template => [
          db.table("cms_theme_templates").insertUsing(
            ["id", "theme_id", "key", "name", "content_json", "revision", "created_at", "updated_at"],
            "select ?, id, ?, ?, ?, 1, ?, ? from cms_themes where id=?",
            template.copyId, template.key, template.name, template.content_json, now, now, id,
          ).statement(),
          prepareCmsTranslationSource(database, {
            key: templateDetailBase(cmsSiteOwnerId, id, template.copyId), owner: "template", id: template.copyId, revision: 1,
            copyKey: templateDetailBase(cmsSiteOwnerId, source.id, template.id),
          }),
        ]),
      ]);
      if (!copied?.rowsWritten) throw new CmsConflictError("Theme or templates changed while copying. Try again.");
      return { id, siteId: cmsSiteOwnerId, name, revision: 1, createdAt: now, updatedAt: now };
    },
    async read(themeIdInput: string) {
      const theme = await readTheme(database, themeIdInput);
      await requireOperationalSite(database, cmsSiteOwnerId);
      return mapThemeDetail(theme);
    },
    async update(
      themeIdInput: string,
      input: Readonly<{ name?: string; contentJson?: string; translationJson?: string; expectedRevision: number }>,
    ) {
      const theme = await readTheme(database, themeIdInput);
      await requireOperationalSite(database, cmsSiteOwnerId);
      if (input.name === undefined && input.contentJson === undefined) {
        throw new CmsValidationError("Invalid theme update");
      }
      const name = input.name === undefined ? theme.name : text(input.name, "name", 128);
      if (!name) throw new CmsValidationError("Invalid name");
      const contentJson = input.contentJson === undefined ? theme.content_json : themeContent(input.contentJson, theme.content_json);
      const expectedRevision = integer(input.expectedRevision, "expectedRevision", 1);
      if (Number(theme.revision) !== expectedRevision) throw new CmsConflictError("CMS theme revision conflict");
      const source = input.contentJson === undefined || input.translationJson === undefined ? undefined : themeTranslation(input.translationJson);
      const db = orm(database);
      const record = db.table("cms_themes").where("id", theme.id).where("revision", expectedRevision);
      const unchanged = contentJson === theme.content_json && name === theme.name && input.contentJson !== undefined;
      const now = new Date().toISOString();
      const update = record.update(unchanged ? { revision: expr.col("revision") } : {
        name, content_json: contentJson, revision: increment("revision", 1), updated_at: now,
      }).statement();
      const translation = input.contentJson !== undefined && (!unchanged || source !== undefined)
        ? [prepareCmsTranslationSource(database, {
          key: layoutDetailBase(cmsSiteOwnerId, theme.id), owner: "layout", id: theme.id,
          revision: expectedRevision + Number(!unchanged), source,
        }, { unchangedSourceChecksum: unchanged && source !== undefined ? await sha256(JSON.stringify(source)) : undefined })]
        : [];
      if (unchanged && !translation.length) return mapThemeDetail(theme);
      const [result] = await database.batch([update, ...translation]);
      if (!result?.rowsWritten) throw new CmsConflictError("CMS theme revision conflict");
      if (unchanged) return mapThemeDetail(theme);
      return {
        id: theme.id,
        siteId: cmsSiteOwnerId,
        name,
        contentJson,
        revision: expectedRevision + 1,
        createdAt: theme.created_at,
        updatedAt: now,
      };
    },
    async remove(themeIdInput: string, expectedRevisionInput: number) {
      const theme = await readTheme(database, themeIdInput);
      await requireOperationalSite(database, cmsSiteOwnerId);
      const expectedRevision = integer(expectedRevisionInput, "expectedRevision", 1);
      if (Number(theme.revision) !== expectedRevision) throw new CmsConflictError("CMS theme revision conflict");
      if (await publishedThemeId(database) === theme.id) {
        throw new CmsConflictError("The published theme cannot be removed");
      }
      const db = orm(database);
      const current = db.table("cms_themes").where("id", theme.id).where("revision", expectedRevision);
      try {
        await database.batch([
          current.update({ revision: expr.col("revision") }).statement(),
          db.table().selectRaw("json_extract(case when changes()>0 then 'null' else 'Theme revision conflict' end, '$') as valid").statement(),
          prepareCmsTranslationRetirement(database, layoutDetailBase(cmsSiteOwnerId, theme.id), expectedRevision),
          prepareThemeTemplateTranslationRetirement(database, templateTranslationPrefix(cmsSiteOwnerId, theme.id), theme.id),
          db.table("cms_theme_templates").where("theme_id", theme.id).delete().statement(),
          current.delete().statement(),
        ]);
      } catch (error) {
        if (!await current.select("id").first()) throw new CmsConflictError("CMS theme revision conflict");
        throw error;
      }
      return { id: theme.id, siteId: cmsSiteOwnerId, deleted: true as const };
    },
    async ensureErrorTemplate(themeIdInput: string) {
      const theme = await readTheme(database, themeIdInput);
      await requireOperationalSite(database, cmsSiteOwnerId);
      await insertErrorTemplate(database, theme.id);
    },
    async listTemplates(themeIdInput: string, offset: number, limit: number, content = true) {
      const theme = await readTheme(database, themeIdInput);
      await requireOperationalSite(database, cmsSiteOwnerId);
      await insertErrorTemplate(database, theme.id);
      const columns = content
        ? "id, theme_id, key, name, content_json, revision, created_at, updated_at"
        : "id, theme_id, key, name, revision, created_at, updated_at";
      const db = orm(database);
      const rows = await db
        .table("cms_theme_templates")
        .selectRaw(columns)
        .whereRaw("theme_id=?")
        .orderByRaw("key, id")
        .limitRaw("?")
        .offsetRaw("?")
        .statement(theme.id, limit, offset)
        .all<TemplateRow>();
      const count = await db
        .table("cms_theme_templates")
        .count("count")
        .where("theme_id", theme.id)
        .first<{ count: number }>();
      return { items: rows.results.map((row) => mapTemplate(row, content)), total: Number(count?.count ?? 0) };
    },
    async readTemplate(templateIdInput: string) {
      const template = await readTemplate(database, templateIdInput);
      await requireOperationalSite(database, cmsSiteOwnerId);
      return mapTemplate(template);
    },
    async ensureInstance(input: Readonly<{ themeId: string; instanceKey: string; name: string }>) {
      const theme = await readTheme(database, input.themeId);
      await requireOperationalSite(database, cmsSiteOwnerId);
      const instanceKey = text(input.instanceKey, "instanceKey", 128);
      if (!instanceKey || !moduleKeyPattern.test(instanceKey)) throw new CmsValidationError("Invalid template instance");
      if (instanceKey === errorTemplateKey) {
        await insertErrorTemplate(database, theme.id);
        return;
      }
      const db = orm(database);
      const existing = await db
        .table("cms_theme_templates")
        .select("id")
        .where("theme_id", theme.id)
        .where("key", instanceKey)
        .first();
      if (existing) return;
      const name = text(input.name, "name", 128);
      if (!name) throw new CmsValidationError("Invalid template name");
      await insertThemeTemplate(database, theme.id, instanceKey, name, "{\"slots\":{}}");
    },
    async createTemplate(input: Readonly<{ themeId: string; baseTemplateKey: string; name: string; contentJson?: string; sourceTemplateId: string }>) {
      const theme = await readTheme(database, input.themeId);
      await requireOperationalSite(database, cmsSiteOwnerId);
      const baseKey = themeModuleKey(input.baseTemplateKey);
      if (baseKey === errorTemplateKey || baseKey.length > 121) throw new CmsValidationError("Invalid base template");
      const installed = await orm(database).table("cms_theme_templates")
        .select("id").where("theme_id", theme.id).where("key", baseKey).first();
      if (!installed) throw new CmsValidationError("Base template is not installed");
      const parentKey = customTemplateBaseKey(baseKey);
      if (parentKey && await orm(database).table("cms_theme_templates")
        .select("id").where("theme_id", theme.id).where("key", parentKey).first()) {
        throw new CmsValidationError("Choose a base template before creating a variant");
      }
      const sourceTemplate = await readTemplate(database, input.sourceTemplateId);
      if (sourceTemplate.theme_id !== theme.id
        || (sourceTemplate.key !== baseKey && customTemplateBaseKey(sourceTemplate.key) !== baseKey)) {
        throw new CmsValidationError("Invalid source template");
      }
      const name = text(input.name, "name", 128);
      if (!name) throw new CmsValidationError("Invalid template name");
      const sourceContent = sourceTemplate.content_json;
      const contentJson = input.contentJson === undefined ? sourceContent : themeContent(input.contentJson, sourceContent);
      const copyKey = contentJson === sourceContent
        ? templateDetailBase(cmsSiteOwnerId, sourceTemplate.theme_id, sourceTemplate.id)
        : undefined;
      return insertCustomTemplate(database, theme.id, baseKey, name, contentJson, copyKey);
    },
    async updateTemplate(templateIdInput: string, input: Readonly<{ name?: string; contentJson?: string; translationJson?: string; expectedRevision: number }>) {
      const template = await readTemplate(database, templateIdInput);
      await requireOperationalSite(database, cmsSiteOwnerId);
      if (input.name === undefined && input.contentJson === undefined) throw new CmsValidationError("Invalid template update");
      const expected = integer(input.expectedRevision, "expectedRevision", 1);
      if (Number(template.revision) !== expected) throw new CmsConflictError("CMS template revision conflict");
      const name = input.name === undefined ? template.name : text(input.name, "name", 128);
      if (!name) throw new CmsValidationError("Invalid template name");
      const contentJson = input.contentJson === undefined ? template.content_json : themeContent(input.contentJson, template.content_json);
      const now = new Date().toISOString();
      const source = input.contentJson === undefined || input.translationJson === undefined ? undefined : themeTranslation(input.translationJson);
      const unchanged = input.contentJson !== undefined && contentJson === template.content_json && name === template.name;
      const translation = input.contentJson !== undefined && (!unchanged || source !== undefined)
        ? [prepareCmsTranslationSource(database, {
          key: templateDetailBase(cmsSiteOwnerId, template.theme_id, template.id), owner: "template", id: template.id,
          revision: expected + Number(!unchanged), source,
        }, { unchangedSourceChecksum: unchanged && source !== undefined ? await sha256(JSON.stringify(source)) : undefined })]
        : [];
      if (unchanged && !translation.length) return mapTemplate(template);
      const db = orm(database);
      const update = db.table("cms_theme_templates").where("id", template.id).where("revision", expected)
        .update(unchanged ? { revision: expr.col("revision") } : {
          name, content_json: contentJson, revision: increment("revision", 1), updated_at: now,
        }).statement();
      const [, result] = await database.batch([lockThemeRecord(database, template.theme_id), update, ...translation]);
      if (!result?.rowsWritten) throw new CmsConflictError("CMS template revision conflict");
      if (unchanged) return mapTemplate(template);
      return mapTemplate({ ...template, name, content_json: contentJson, revision: expected + 1, updated_at: now });
    },
    async removeTemplate(templateIdInput: string, expectedRevisionInput: number) {
      const { template, statements } = await prepareTemplateRemoval(database, templateIdInput, expectedRevisionInput);
      const retire = prepareCmsTranslationRetirement(database,
        templateDetailBase(cmsSiteOwnerId, template.theme_id, template.id), Number(template.revision));
      await database.batch([...statements, retire]);
      return { id: template.id, siteId: cmsSiteOwnerId, themeId: template.theme_id, key: template.key, deleted: true as const };
    },
    async readPageDocument(pageIdInput: string) {
      const page = await readPageDocumentRow(database, pageIdInput);
      await requireOperationalSite(database, cmsSiteOwnerId);
      return mapPageDocument(page);
    },
    async updatePageDocument(input: Readonly<{ pageId: string; entryId: string; expectedRevision: number; contentJson: string; translationJson?: string }>) {
      const page = await readPageDocumentRow(database, input.pageId);
      await requireOperationalSite(database, cmsSiteOwnerId);
      const entryId = uuid(input.entryId, "entryId");
      const expected = integer(input.expectedRevision, "expectedRevision", 1);
      if (page.entry_id !== entryId || Number(page.entry_revision) !== expected) throw new CmsConflictError("CMS page revision conflict");
      const contentJson = themeContent(input.contentJson, page.content_json);
      const source = input.translationJson === undefined ? undefined : themeTranslation(input.translationJson);
      const unchanged = contentJson === page.content_json;
      if (unchanged && source === undefined) return { ...mapPageDocument(page), snapshotWorkMarker: undefined };
      const now = new Date().toISOString();
      const table = await entryTableForModule(database, page.module_id);
      if (!table) throw new CmsConflictError("CMS page revision conflict");
      const db = orm(database);
      const translation = prepareCmsTranslationSource(database, {
        key: pageDetailBase(cmsSiteOwnerId, page.module_id, page.entry_id), owner: "page", id: page.id,
        revision: expected + Number(!unchanged), source,
      }, { unchangedSourceChecksum: unchanged && source !== undefined ? await sha256(JSON.stringify(source)) : undefined });
      const work = await preparePageSnapshotWork(database, page.id);
      if (unchanged) {
        const results = await database.batch([
          db.table(fromExpression(table.quoted)).updateRaw("revision=revision")
            .whereRaw("id=? and page_id=? and revision=?", entryId, page.id, expected).statement(),
          translation,
          ...work.statements,
        ]);
        if (!results[0]?.rowsWritten) throw new CmsConflictError("CMS page revision conflict");
        await work.complete(results.slice(2));
        return { ...mapPageDocument(page), snapshotWorkMarker: work.marker };
      }
      const saved = await database.batch([
        db
          .table("cms_pages")
          .updateRaw("content_json=?, updated_at=?")
          .whereRaw(
            `id=? and exists (select 1 from ${table.quoted} where id=? and page_id=? and revision=?) and exists (select 1 from cms_modules where id=? and ${entityTableExistsSql()}=?)`,
          )
          .statement(
            contentJson,
            now,
            page.id,
            entryId,
            page.id,
            expected,
            page.module_id,
            Number(table.entity),
          ),
        db
          .table(fromExpression(table.quoted))
          .updateRaw("revision=revision+1, updated_at=?")
          .whereRaw("id=? and page_id=? and revision=? and changes()=1")
          .statement(now, entryId, page.id, expected),
        translation,
        db
          .table("cms_modules")
          .updateRaw("entry_epoch=entry_epoch+1")
          .whereRaw("id=? and changes()>0", page.module_id)
          .statement(),
        ...work.statements,
      ]);
      if (!saved[0]?.rowsWritten || !saved[1]?.rowsWritten) throw new CmsConflictError("CMS page revision conflict");
      await work.complete(saved.slice(4));
      return { ...mapPageDocument({ ...page, content_json: contentJson, entry_revision: expected + 1 }), snapshotWorkMarker: work.marker };
    },
    async listPageLocales(pageIdInput: string) {
      const { page, locales } = await requirePageContentPage(database, pageIdInput);
      const allowed = new Set(contentLocaleTargets(locales));
      const db = orm(database);
      const rows = await db
        .table("cms_page_locales")
        .select("locale", "revision")
        .where("page_id", page.id)
        .orderBy("locale")
        .getResult<{ locale: string; revision: number }>();
      return rows.results.flatMap((row) => allowed.has(row.locale) ? [{ pageId: page.id, locale: row.locale, revision: Number(row.revision) }] : []);
    },
    async createPageLocale(pageIdInput: string, localeInput: string) {
      const { page, locales } = await requirePageContentPage(database, pageIdInput);
      const locale = requireContentLocale(locales, localeInput);
      const entry = resources.translation ? await readEntryForPage(database, page.module_id, page.id) : undefined;
      const key = entry ? pageDetailBase(cmsSiteOwnerId, page.module_id, entry.id) : undefined;
      const translated = resources.translation && key
        ? await translatePageDocuments(database, resources.translation, { ...locales, siteId: cmsSiteOwnerId }, locale, [key])
        : undefined;
      const value = key ? translated?.value(key) : undefined;
      let contentJson = themeContent(page.content_json);
      if (value !== undefined) {
        const initial = translatedDocument(value, JSON.parse(contentJson) as JsonValue);
        try {
          contentJson = themeContent(JSON.stringify(initial ?? {}));
        } catch (error) {
          if (!(error instanceof CmsValidationError)) throw error;
        }
      }
      try {
        const db = orm(database);
        const currentPage = db.table("cms_pages")
          .where("id", page.id)
          .where("template_key", page.template_key)
          .whereBinary("content_json", page.content_json)
          .update({ content_json: expr.col("content_json") })
          .statement();
        const insertDraft = db.table("cms_page_locales").insertUsing(
          ["page_id", "locale", "content_json", "revision", "published"],
          "select ?, ?, ?, 1, 0 where changes()>0",
          page.id, locale, contentJson,
        ).statement();
        const [, inserted] = await database.batch([currentPage, insertDraft]);
        if (!inserted?.rowsWritten) throw new CmsConflictError("CMS page changed while creating the locale draft");
      } catch (error) {
        if (isDatabaseConstraintError(error, "unique")) throw new CmsConflictError("Page locale already exists");
        throw error;
      }
      return { pageId: page.id, siteId: cmsSiteOwnerId, locale, contentJson, revision: 1 };
    },
    async readPageLocale(pageIdInput: string, localeInput: string) {
      const { page, locales } = await requirePageContentPage(database, pageIdInput);
      const locale = requireContentLocale(locales, localeInput);
      const row = await readPageLocaleRow(database, page.id, locale);
      if (!row) throw new CmsNotFoundError("Page locale not found");
      return { pageId: page.id, locale, contentJson: row.content_json, revision: Number(row.revision) };
    },
    async savePageLocale(input: Readonly<{ pageId: string; locale: string; expectedRevision: number; expectedTemplateKey?: string; contentJson: string }>) {
      const { page, locales } = await requirePageContentPage(database, input.pageId);
      const locale = requireContentLocale(locales, input.locale);
      const expected = integer(input.expectedRevision, "expectedRevision", 1);
      if (input.expectedTemplateKey !== undefined && input.expectedTemplateKey !== page.template_key) {
        throw new CmsConflictError("The page template has changed. Reopen the page before saving its content.");
      }
      const contentJson = themeContent(input.contentJson);
      if (sectionIds(JSON.parse(contentJson)).some((id) => !shortSectionId.test(id))) {
        const current = await readPageLocaleRow(database, page.id, locale);
        if (current) requireCurrentSectionIds(current.content_json);
      }
      const db = orm(database);
      let update = db
        .table("cms_page_locales")
        .updateRaw("content_json=?, revision=revision+1, published=1", contentJson)
        .whereRaw("page_id=? and locale=? and revision=?", page.id, locale, expected);
      if (input.expectedTemplateKey !== undefined) {
        update = update.whereRaw(
          "exists (select 1 from cms_pages where id=? and template_key=?)",
          page.id,
          input.expectedTemplateKey,
        );
      }
      const work = await preparePageSnapshotWork(database, page.id, locale);
      const results = await database.batch([update.statement(), ...work.statements]);
      if (!results[0]?.rowsWritten) {
        if (!await readPageLocaleRow(database, page.id, locale)) throw new CmsNotFoundError("Page locale not found");
        throw new CmsConflictError("CMS page revision conflict");
      }
      await work.complete(results.slice(1));
      return { pageId: page.id, siteId: cmsSiteOwnerId, locale, contentJson, revision: expected + 1, snapshotWorkMarker: work.marker };
    },
    async deletePageLocale(pageIdInput: string, localeInput: string, expectedRevisionInput: number) {
      const { page, locales } = await requirePageContentPage(database, pageIdInput);
      const locale = requireContentLocale(locales, localeInput);
      const expected = integer(expectedRevisionInput, "expectedRevision", 1);
      const db = orm(database);
      const removal = db
        .table("cms_page_locales")
        .where("page_id", page.id)
        .where("locale", locale)
        .where("revision", expected)
        .delete()
        .statement();
      const work = await preparePageSnapshotWork(database, page.id, locale);
      const results = await database.batch([removal, ...work.statements]);
      if (!results[0]?.rowsWritten) {
        if (!await readPageLocaleRow(database, page.id, locale)) throw new CmsNotFoundError("Page locale not found");
        throw new CmsConflictError("CMS page revision conflict");
      }
      await work.complete(results.slice(1));
      return { pageId: page.id, siteId: cmsSiteOwnerId, locale, deleted: true as const, snapshotWorkMarker: work.marker };
    },
  };
}

export async function copyPageContentLocales(database: Database, sourcePageId: string, targetPageId: string) {
  const db = orm(database);
  const rows = await db
    .table("cms_page_locales")
    .select("locale", "content_json", "revision", "published")
    .where("page_id", sourcePageId)
    .getResult<{ locale: string; content_json: string; revision: number; published: number }>();
  for (const row of rows.results) {
    const db = orm(database);
    await db
      .table("cms_page_locales")
      .insert({
        page_id: targetPageId,
        locale: row.locale,
        content_json: row.content_json,
        revision: row.revision,
        published: row.published,
      })
      .run();
  }
}

export async function readPageContentLocale(
  database: Database,
  pageId: string,
  locale: string,
  locales: Readonly<{ defaultLocale: string; supportedLocales: readonly string[] }> | undefined,
  cache?: Cache,
  prefetched?: string | null,
): Promise<JsonValue | undefined> {
  const code = locale.trim().toLowerCase();
  if (!locales || !code || code === locales.defaultLocale.toLowerCase()) return undefined;
  if (!locales.supportedLocales.some((item) => item.toLowerCase() === code)) return undefined;
  return await readPageLocaleRecord(database, cache, pageId, code, prefetched) ?? undefined;
}

const pageLocalePattern = /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/;

function contentLocaleTargets(locales: Readonly<{ defaultLocale: string; supportedLocales: readonly string[] }> | undefined) {
  if (!locales) return [];
  const source = locales.defaultLocale.toLowerCase();
  return locales.supportedLocales.map((item) => item.toLowerCase()).filter((item) => item !== source);
}

async function requirePageContentPage(database: Database, pageIdInput: string) {
  const { value: { defaultLocale, supportedLocales, localeRouting } } = await requireOperationalSite(database, cmsSiteOwnerId);
  const pageId = uuid(pageIdInput, "pageId");
  const db = orm(database);
  const page = await db
    .table("cms_pages")
    .select("id", "content_json", "template_key", "module_id")
    .where("id", pageId)
    .first<{ id: string; content_json: string; template_key: string; module_id: string }>();
  if (!page) throw new CmsNotFoundError("CMS page not found");
  return { page, locales: { defaultLocale, supportedLocales, localeRouting } };
}

function requireContentLocale(locales: CmsSiteLocales, localeInput: string) {
  const locale = text(localeInput, "locale", 35)?.toLowerCase();
  if (!locale || !pageLocalePattern.test(locale)) throw new CmsValidationError("Invalid locale");
  if (locale === locales.defaultLocale.toLowerCase()) throw new CmsValidationError("The default locale uses the page document");
  if (!locales.supportedLocales.some((item) => item.toLowerCase() === locale)) throw new CmsValidationError("Page locale must be supported by the site");
  return locale;
}

async function readPageLocaleRow(database: Database, pageId: string, locale: string) {
  const db = orm(database);
  return db
    .table("cms_page_locales")
    .select("content_json", "revision")
    .where("page_id", pageId)
    .where("locale", locale)
    .first<{ content_json: string; revision: number }>();
}

function customTemplateBaseKey(key: string) {
  const separator = key.lastIndexOf(".");
  return separator > 0 && /^[a-z0-9]{6}$/.test(key.slice(separator + 1)) ? key.slice(0, separator) : undefined;
}

async function insertCustomTemplate(database: Database, themeId: string, baseKey: string, name: string, contentJson: string, copyKey?: string) {
  const alphabet = "abcdefghijklmnopqrstuvwxyz234567";
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const suffix = Array.from(crypto.getRandomValues(new Uint8Array(6)), (byte) => alphabet[byte & 31]).join("");
    try {
      return await insertThemeTemplate(database, themeId, `${baseKey}.${suffix}`, name, contentJson, copyKey);
    } catch (error) {
      if (!(error instanceof CmsConflictError) || attempt === 4) throw error;
    }
  }
  throw new CmsConflictError("Unable to create a unique template key");
}

export async function ensureDefaultTemplates(
  database: Database,
  siteId: string,
  seeds: readonly Readonly<{ instanceKey: string; label: string }>[] = [],
) {
  const themes = await createCmsThemeService(database).list(siteId);
  if (!themes.items.length) return;
  const templates = createCmsThemeService(database);
  for (const theme of themes.items) {
    await templates.ensureErrorTemplate(theme.id);
    for (const seed of seeds) {
      await templates.ensureInstance({ themeId: theme.id, instanceKey: seed.instanceKey, name: seed.label });
    }
  }
}

async function insertErrorTemplate(database: Database, themeId: string) {
  const db = orm(database);
  const existing = await db
    .table("cms_theme_templates")
    .select("id")
    .where("theme_id", themeId)
    .where("key", errorTemplateKey)
    .first();
  if (existing) return;
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const contentJson = JSON.stringify({ slots: {} });
  try {
    const db = orm(database);
    const insert = db
      .table("cms_theme_templates")
      .insert({
        id,
        theme_id: themeId,
        key: errorTemplateKey,
        name: "HTTP Error",
        content_json: contentJson,
        revision: 1,
        created_at: now,
        updated_at: now,
      })
      .statement();
    await database.batch([insert, prepareCmsTranslationSource(database, {
      key: templateDetailBase(cmsSiteOwnerId, themeId, id), owner: "template", id, revision: 1,
    })]);
  } catch (error) {
    if (isDatabaseConstraintError(error, "unique")) return;
    throw error;
  }
}

function themeModuleKey(value: string) {
  const key = value.trim();
  if (!moduleKeyPattern.test(key) || key.length > 128) throw new CmsValidationError("Invalid module key");
  return key;
}

export function templateDefinitionKey(instanceKey: string, directories: readonly string[] = []) {
  if (directories.includes(instanceKey)) return instanceKey;
  const matched = directories.filter((key) => instanceKey.startsWith(`${key}.`)).sort((left, right) => right.length - left.length)[0];
  if (matched) return matched;
  const dot = instanceKey.lastIndexOf(".");
  return dot > 0 ? instanceKey.slice(0, dot) : instanceKey;
}

function mapTemplate(row: TemplateRow, content = true) {
  const definitionKey = templateDefinitionKey(row.key);
  return {
    id: row.id,
    siteId: cmsSiteOwnerId,
    themeId: row.theme_id,
    key: row.key,
    name: row.name.replace(/^([A-Za-z][A-Za-z0-9 -]*) \/ \u9ed8\u8ba4\u6a21[\u677f\u7248]$/u, "$1 / Default"),
    definitionKey,
    groupKey: definitionKey,
    ...(content ? { contentJson: row.content_json } : {}),
    revision: Number(row.revision),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function insertThemeTemplate(database: Database, themeId: string, key: string, name: string, contentJson: string, copyKey?: string) {
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  try {
    const db = orm(database);
    await database.batch([lockThemeRecord(database, themeId), db
      .table("cms_theme_templates")
      .insert({
        id,
        theme_id: themeId,
        key,
        name,
        content_json: contentJson,
        revision: 1,
        created_at: now,
        updated_at: now,
      })
      .statement(), prepareCmsTranslationSource(database, {
        key: templateDetailBase(cmsSiteOwnerId, themeId, id), owner: "template", id, revision: 1, copyKey,
      })]);
  } catch (error) {
    if (isDatabaseConstraintError(error, "unique")) throw new CmsConflictError("CMS template key already exists");
    throw error;
  }
  return mapTemplate(await readTemplate(database, id));
}

function mapPageDocument(row: PageDocumentRow) {
  return {
    id: row.id,
    siteId: cmsSiteOwnerId,
    moduleId: row.module_id,
    templateKey: row.template_key,
    routePath: row.route_path,
    contentJson: row.content_json,
    entryId: row.entry_id,
    entryRevision: Number(row.entry_revision),
    revision: Number(row.entry_revision),
  };
}

async function assertPublishedPageTemplates(database: Database, themeId: string) {
  const missing: string[] = [];
  let after = "";
  while (missing.length < 6) {
    const { results } = await database.prepare(
      "select page.id as page_id, page.module_id, page.route_path, page.template_key " +
      "from cms_pages page join cms_modules module on module.id=page.module_id " +
      "where page.route_path>? and page.status='active' and module.status='active' " +
      "and not exists (select 1 from cms_theme_templates where theme_id=? and key=page.template_key) " +
      "order by page.route_path limit 100",
    ).bind(after, themeId).all<{ page_id: string; module_id: string; route_path: string; template_key: string }>();
    const entries = await readPageEntries(database, results.map(page => ({
      moduleId: page.module_id, pageId: page.page_id,
    })), true);
    for (const page of results) {
      if (entries.has(page.page_id)) missing.push(`${page.route_path} (${page.template_key})`);
      if (missing.length === 6) break;
    }
    if (results.length < 100) break;
    after = results[results.length - 1]!.route_path;
  }
  if (missing.length) {
    const pages = missing.slice(0, 5).join(", ");
    throw new CmsConflictError(`This theme is missing templates for published pages: ${pages}${missing.length > 5 ? ", …" : ""}`);
  }
}

function lockThemeRecord(database: Database, themeId: string) {
  return orm(database).table("cms_themes").where("id", themeId).update({ revision: expr.col("revision") }).statement();
}

export async function prepareTemplateRemoval(database: Database, templateId: string, expectedRevision: number, mode?: "replace") {
  const template = await readTemplate(database, templateId);
  await requireOperationalSite(database, cmsSiteOwnerId);
  const expected = integer(expectedRevision, "expectedRevision", 1);
  if (Number(template.revision) !== expected) throw new CmsConflictError("CMS template revision conflict");
  if (template.key === errorTemplateKey) throw new CmsConflictError("The error template cannot be removed");
  if (mode !== "replace" && !customTemplateBaseKey(template.key)) throw new CmsConflictError("Base templates cannot be removed");
  const db = orm(database);
  if (await db.table("cms_pages").where("template_key", template.key).select("id").limit(1).first()) {
    throw new CmsConflictError("CMS template is used by a page");
  }
  if (await db.table("cms_modules").where("default_template_key", template.key).select("id").limit(1).first()) {
    throw new CmsConflictError("CMS template is used as a module default");
  }
  const statements: DatabaseStatement[] = [
    lockThemeRecord(database, template.theme_id),
    db.table().selectRaw(
      "case when exists (select 1 from cms_theme_templates where id=? and revision=?) and not exists (select 1 from cms_pages where template_key=?) and not exists (select 1 from cms_modules where default_template_key=?) then 1 else json_extract('CMS template changed', '$') end as valid",
      template.id, expected, template.key, template.key,
    ).statement(),
    db.table("cms_theme_templates").where("id", template.id).delete().statement(),
  ];
  return { template, statements };
}

async function readTemplate(database: Database, templateIdInput: string) {
  const db = orm(database);
  const template = await db
    .table("cms_theme_templates")
    .select("id", "theme_id", "key", "name", "content_json", "revision", "created_at", "updated_at")
    .where("id", uuid(templateIdInput, "templateId"))
    .first<TemplateRow>();
  if (!template) throw new CmsNotFoundError("CMS template not found");
  return template;
}

async function readPageDocumentRow(database: Database, pageIdInput: string) {
  const db = orm(database);
  const page = await db
    .table("cms_pages")
    .as("page")
    .project(
      expr.col("page.id"),
      expr.col("page.module_id"),
      expr.col("page.template_key"),
      expr.col("page.route_path"),
      expr.col("page.content_json"),
    )
    .where(expr.eq(expr.col("page.id"), uuid(pageIdInput, "pageId")))
    .limit(1)
    .first<Omit<PageDocumentRow, "entry_id" | "entry_revision">>();
  if (!page) throw new CmsNotFoundError("CMS page not found");
  const entry = await readEntryForPage(database, page.module_id, page.id);
  if (!entry) throw new CmsNotFoundError("CMS page not found");
  return { ...page, entry_id: entry.id, entry_revision: entry.revision };
}

function mapTheme(row: ThemeRow) {
  return {
    id: row.id,
    siteId: cmsSiteOwnerId,
    name: row.name,
    revision: row.revision,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapThemeDetail(row: ThemeRow) {
  return { ...mapTheme(row), contentJson: row.content_json };
}

function themeTranslation(value: string): JsonValue {
  const json = jsonText(value, "translationJson");
  const parsed = JSON.parse(json) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new CmsValidationError("Invalid translationJson");
  }
  return parsed as JsonValue;
}

const shortSectionId = /^[a-z]{3}$/;

function sectionIds(document: unknown) {
  if (!document || typeof document !== "object" || !("slots" in document)) return [];
  const slots = document.slots;
  if (!slots || typeof slots !== "object" || Array.isArray(slots)) return [];
  return Object.values(slots).flatMap((items) => Array.isArray(items) ? items.flatMap((item) =>
    item && typeof item === "object" && typeof item.id === "string" ? [item.id] : [],
  ) : []);
}

function requireCurrentSectionIds(previousJson: string) {
  const ids = sectionIds(JSON.parse(previousJson));
  if (ids.every((id) => shortSectionId.test(id))) {
    throw new CmsConflictError("Component IDs changed. Reload the editor before saving.");
  }
}

function themeContent(value: string, previousJson?: string) {
  const json = jsonText(value, "contentJson");
  const parsed = JSON.parse(json) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new CmsValidationError("Invalid contentJson");
  }
  const document = parsed as Record<string, unknown>;
  validateStoredSettings(document);
  if (document.slots !== undefined) {
    if (!document.slots || typeof document.slots !== "object" || Array.isArray(document.slots)) throw new CmsValidationError("Invalid contentJson");
    const shortIds = new Set<string>();
    let hasLegacyIds = false;
    for (const sections of Object.values(document.slots)) {
      if (!Array.isArray(sections)) throw new CmsValidationError("Invalid theme slot");
      const ids = new Set<string>();
      for (const section of sections) {
        if (!section || typeof section !== "object" || Array.isArray(section) || typeof section.id !== "string" || !section.id || ids.has(section.id)
          || typeof section.key !== "string" || !section.key) throw new CmsValidationError("Invalid theme section");
        ids.add(section.id);
        if (shortSectionId.test(section.id)) {
          if (shortIds.has(section.id)) throw new CmsValidationError("Invalid theme section");
          shortIds.add(section.id);
        } else hasLegacyIds = true;
        validateStoredSettings(section);
      }
    }
    if (previousJson !== undefined && hasLegacyIds) requireCurrentSectionIds(previousJson);
  }
  const cleaned = omitStoredParagraphValues(parsed);
  return cleaned === parsed ? json : JSON.stringify(cleaned);
}

function validateStoredSettings(value: Record<string, unknown>) {
  if (Object.hasOwn(value, "setting") || (value.settings !== undefined && (!value.settings || typeof value.settings !== "object" || Array.isArray(value.settings)))) {
    throw new CmsValidationError("Invalid theme settings");
  }
}

async function publishedThemeId(database: Database, _siteId?: string) {
  const site = await readSiteRecord(cmsConfigFrom(database));
  return site?.value.publishedThemeId ?? null;
}

async function readTheme(database: Database, themeIdInput: string) {
  const db = orm(database);
  const theme = await db
    .table("cms_themes")
    .select("id", "name", "content_json", "revision", "created_at", "updated_at")
    .where("id", uuid(themeIdInput, "themeId"))
    .first<ThemeRow>();
  if (!theme) throw new CmsNotFoundError("CMS theme not found");
  return theme;
}

function initialThemeName(value: string) {
  const trimmed = value.trim().slice(0, 128).trim();
  return trimmed || "Theme";
}

function copyThemeName(value: string) {
  const suffix = " Copy";
  const base = value.trim().slice(0, 128 - suffix.length).trim() || "Theme";
  return `${base}${suffix}`;
}

const ticketEncoder = new TextEncoder();
const ticketSalt = ticketEncoder.encode("sitenera:theme-ticket:v1");

export class ThemeKeyMissingError extends Error {
  constructor() {
    super("THEME_KEY is not configured");
    this.name = "ThemeKeyMissingError";
  }
}
export type EditorPermission = CmsEditorPermission;

export type EditorTicket = Readonly<{
  ticket: string;
  webOrigin: string;
  permissions: readonly EditorPermission[];
  issuedAt: string;
  expiresAt: string;
}>;

export async function issueEditorTicket(
  cache: Cache,
  themeKey: string | undefined,
  input: Readonly<{ webOrigin: string; expiresInSeconds: number }>,
): Promise<EditorTicket> {
  const secret = requireThemeKey(themeKey);
  const webOrigin = editorOrigin(input.webOrigin);
  const issuedAt = new Date();
  const expiresAt = new Date(issuedAt.getTime() + input.expiresInSeconds * 1000);
  const ticket = randomEditorTicket();
  const sealed = await sealTicketRecord(secret, {
    webOrigin,
    permissions: cmsEditorPermissions,
    expiresAt: expiresAt.toISOString(),
  });
  await cache.put(editorTicketKey(await sha256(ticket)), sealed, { expirationTtl: input.expiresInSeconds });
  return {
    ticket,
    webOrigin,
    permissions: cmsEditorPermissions,
    issuedAt: issuedAt.toISOString(),
    expiresAt: expiresAt.toISOString(),
  };
}

export async function verifyEditorTicket(
  cache: Cache,
  themeKey: string | undefined,
  input: Readonly<{ ticket: string; permission: string; webOrigin: string }>,
): Promise<Readonly<{ valid: boolean; webOrigin?: string; permission?: string }>> {
  const secret = readThemeKeyOrEmpty(themeKey);
  const webOrigin = editorOriginOrEmpty(input.webOrigin);
  if (!secret || !webOrigin || !cmsEditorPermissions.includes(input.permission as EditorPermission)) return { valid: false };
  const key = editorTicketKey(await sha256(input.ticket));
  const stored = await cache.get(key);
  if (!stored) return { valid: false };
  const record = await openTicketRecord(secret, stored);
  if (!record) return { valid: false };
  const expiresAt = typeof record.expiresAt === "string" ? Date.parse(record.expiresAt) : Number.NaN;
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
    await cache.delete(key);
    return { valid: false };
  }
  const allowed = Array.isArray(record.permissions) && record.permissions.includes(input.permission);
  if (record.webOrigin !== webOrigin || !allowed) return { valid: false };
  return { valid: true, webOrigin, permission: input.permission };
}

function requireThemeKey(themeKey: string | undefined) {
  const secret = readThemeKeyOrEmpty(themeKey);
  if (!secret) throw new ThemeKeyMissingError();
  return secret;
}

function readThemeKeyOrEmpty(themeKey: string | undefined) {
  if (typeof themeKey !== "string") return "";
  const secret = themeKey.trim();
  return secret.length >= MIN_THEME_KEY_LENGTH ? secret : "";
}

async function sealTicketRecord(
  themeKey: string,
  record: Readonly<{ webOrigin: string; permissions: readonly string[]; expiresAt: string }>,
) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    await themeTicketKey(themeKey),
    ticketEncoder.encode(JSON.stringify(record)),
  );
  return `v1.${ticketBase64(iv)}.${ticketBase64(new Uint8Array(encrypted))}`;
}

async function openTicketRecord(themeKey: string, value: string) {
  const parts = value.split(".");
  if (parts.length !== 3 || parts[0] !== "v1" || !parts[1] || !parts[2]) return undefined;
  try {
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: ticketUnbase64(parts[1]) as BufferSource },
      await themeTicketKey(themeKey),
      ticketUnbase64(parts[2]) as BufferSource,
    );
    const record = JSON.parse(new TextDecoder().decode(plain)) as {
      webOrigin?: unknown;
      permissions?: unknown;
      expiresAt?: unknown;
    };
    if (!record || typeof record !== "object" || Array.isArray(record)) return undefined;
    return record;
  } catch {
    return undefined;
  }
}

async function themeTicketKey(themeKey: string) {
  const root = await crypto.subtle.importKey(
    "raw",
    ticketEncoder.encode(themeKey),
    "HKDF",
    false,
    ["deriveKey"],
  );
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: ticketSalt, info: ticketEncoder.encode("editor-ticket") },
    root,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

function ticketBase64(value: Uint8Array) {
  let binary = "";
  for (const byte of value) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function ticketUnbase64(value: string) {
  const normalized = value.replaceAll("-", "+").replaceAll("_", "/");
  const binary = atob(normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "="));
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function editorTicketKey(hash: string) {
  return `editor-ticket:${hash}`;
}

function editorOrigin(value: string) {
  const parsed = editorOriginOrEmpty(value);
  if (!parsed) throw new CmsValidationError("Invalid web origin");
  return parsed;
}

function editorOriginOrEmpty(value: string) {
  try {
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol) || url.origin !== value) return "";
    return url.origin;
  } catch {
    return "";
  }
}

export async function issuePreviewTicket(
  database: Database,
  cache: Cache,
  input: Readonly<{
    siteId?: string;
    themeId: string;
    path?: string;
    locale?: string;
    mode?: ServiceMode;
    serviceOrigin?: string;
  }>,
) {
  await requireOperationalSite(database, input.siteId);
  const siteId = cmsSiteOwnerId;
  const theme = await readTheme(database, input.themeId);
  const siteLocales = await readCmsSiteLocales(database);
  if (!siteLocales) throw new CmsNotFoundError("CMS theme not found");
  const domains = (await readDomainsRecord(cmsConfigFrom(database))).value.items;
  const now = Date.now();
  const maxExpiresAt = now + previewTicketMaxSeconds * 1000;
  const expiresAt = Math.min(now + previewTicketSeconds * 1000, maxExpiresAt);
  const ticket = crypto.randomUUID();
  const url = buildPreviewUrl({
    mode: input.mode ?? "production",
    serviceOrigin: input.serviceOrigin,
    path: input.path ?? "/",
    locale: input.locale,
    site: {
      defaultLocale: siteLocales.defaultLocale,
      supportedLocales: [...siteLocales.supportedLocales],
      localeRouting: siteLocales.localeRouting,
    },
    domains: domains.map((domain) => ({
      host: domain.host,
      canonicalPolicy: domain.canonicalPolicy,
      defaultLocale: domain.defaultLocale,
    })),
    ticket,
  });
  const record = {
    siteId,
    themeId: theme.id,
    durationSeconds: previewTicketSeconds,
    maxExpiresAt: new Date(maxExpiresAt).toISOString(),
    expiresAt: new Date(expiresAt).toISOString(),
  };
  await cache.put(previewTicketKey(ticket), JSON.stringify(record), {
    expirationTtl: Math.max(1, Math.ceil((expiresAt - now) / 1000)),
  });
  return { ticket, themeId: theme.id, siteId, expiresAt: record.expiresAt, url };
}

export async function readPreviewTicket(cache: Cache, ticket: string, input: { renew?: boolean } = {}) {
  if (!previewTicketPattern.test(ticket)) return undefined;
  const key = previewTicketKey(ticket);
  const stored = await cache.get(key);
  if (!stored) return undefined;
  const record = previewTicketRecord(stored);
  const now = Date.now();
  const next = record ? nextPreviewExpiry(record, now) : undefined;
  if (!record || !next) {
    if (input.renew !== false) await cache.delete(key);
    return undefined;
  }
  if (input.renew === false || !next.renew) return record;
  const updated = { ...record, expiresAt: new Date(next.expiresAt).toISOString() };
  await cache.put(key, JSON.stringify(updated), {
    expirationTtl: Math.max(1, Math.ceil((next.expiresAt - now) / 1000)),
  });
  return updated;
}

function nextPreviewExpiry(
  record: Readonly<{ durationSeconds: number; maxExpiresAt: string; expiresAt: string }>,
  now: number,
) {
  const expiresAt = Date.parse(record.expiresAt);
  const maxExpiresAt = Date.parse(record.maxExpiresAt);
  if (!Number.isFinite(expiresAt) || !Number.isFinite(maxExpiresAt) || expiresAt <= now || maxExpiresAt <= now) return undefined;
  const span = record.durationSeconds * 1000;
  const remaining = expiresAt - now;
  if (remaining * 5 >= span * 4) return { expiresAt, renew: false as const };
  const renewed = Math.min(now + span, maxExpiresAt);
  if (renewed <= expiresAt) return { expiresAt, renew: false as const };
  return { expiresAt: renewed, renew: true as const };
}

function previewTicketRecord(value: string) {
  try {
    const parsed = JSON.parse(value) as {
      siteId?: unknown;
      themeId?: unknown;
      durationSeconds?: unknown;
      maxExpiresAt?: unknown;
      expiresAt?: unknown;
    };
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
    if (typeof parsed.siteId !== "string" || typeof parsed.themeId !== "string") return undefined;
    if (typeof parsed.maxExpiresAt !== "string" || typeof parsed.expiresAt !== "string") return undefined;
    if (typeof parsed.durationSeconds !== "number" || !Number.isSafeInteger(parsed.durationSeconds) || parsed.durationSeconds <= 0) return undefined;
    return {
      siteId: parsed.siteId,
      themeId: parsed.themeId,
      durationSeconds: parsed.durationSeconds,
      maxExpiresAt: parsed.maxExpiresAt,
      expiresAt: parsed.expiresAt,
    };
  } catch {
    return undefined;
  }
}

const previewTicketPrefix = "preview-ticket:";
const previewTicketPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function previewTicketKey(ticket: string) {
  return `${previewTicketPrefix}${ticket}`;
}

function randomEditorTicket() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function sha256(value: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
