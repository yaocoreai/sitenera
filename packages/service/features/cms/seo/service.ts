import { orm } from "@platform/database/builder.ts";
import { cmsModuleKindHasPages, cmsModuleKindsWithPages } from "@service/features/cms/contract/module-kind.ts";
import type { JsonValue } from "@platform/schema/index.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { Config } from "../../../common/config/contracts.ts";
import { isStaleConfigError } from "../../../common/config/service.ts";
import { CmsConflictError, CmsNotFoundError, CmsValidationError, boolean, text, uuid } from "../shared.ts";
import {
  cmsConfigFrom,
  cmsSiteConfigKey,
  cmsSiteOwnerId,
  cmsSiteSeoConfigKey,
  commitConfigPlans,
  parseSiteSeoDocument,
  readVersioned,
  type SiteSeoDocument,
} from "../site/document.ts";
import { requireOperationalSite } from "../site/lifecycle.ts";
import { preparePageSnapshotWork } from "../page/snapshot-work.ts";
import { defaultSiteSeoContent, getSeoProfiles } from "./profiles.ts";

import { paginationCopy } from "./pagination.ts";

const schemaVersion = "2026-08-01";
export const defaultRobotsTxt = "User-agent: *\nAllow: /\n";
export { defaultSiteSeoContent };
export { syncPaginationSource } from "./pagination.ts";
export { seoGenerateAgent, seoGenerateInstructions } from "./agent.ts";

type LocalSeoPublication = { locale: string; siteVersion: number; noindex: number };

async function commitPageSeo(database: Database, pageId: string, statement: ReturnType<Database["prepare"]>, local?: LocalSeoPublication) {
  const commit = async (scope?: LocalSeoPublication) => {
    const work = await preparePageSnapshotWork(database, pageId, scope?.locale, "seo");
    // Use the config visibility constraint to abort the batch if the scope changed after the initial read.
    const writes = scope ? [orm(database).table("config_records").where("key", cmsSiteConfigKey).updateRaw("visibility=?", "stale")
      .whereRaw("(deleted_at is not null or version<>? or coalesce((select noindex from cms_seo_locales where page_id=? and locale=?), 0)<>?)",
        scope.siteVersion, pageId, scope.locale, scope.noindex)
      .statement(), statement] : [statement];
    const results = await database.batch([...writes, ...work.statements]);
    await work.complete(results.slice(writes.length));
    return { snapshotWorkMarker: work.marker, publicationLocale: scope?.locale };
  };
  try {
    return await commit(local);
  } catch (error) {
    if (!isStaleConfigError(error)) throw error;
    return commit();
  }
}

export function createCmsSeoService(database: Database, config: Config = cmsConfigFrom(database)) {
  return {
    profiles: () => getSeoProfiles(),
    async readSite() {
      await requireOperationalSite(database, undefined, config);
      const record = await readSiteSeo(config);
      if (!record) return undefined;
      return presentSite(record.value, record.version);
    },
    async updateSite(input: Record<string, unknown>) {
      await requireOperationalSite(database, undefined, config);
      const current = await readSiteSeo(config);
      if (!current) throw new CmsNotFoundError("CMS SEO template not found");
      const expected = revision(input.expectedRevision);
      if (expected !== current.version) throw new CmsConflictError("CMS SEO template revision conflict");
      const now = new Date().toISOString();
      const next: SiteSeoDocument = {
        schemaVersion,
        content: seoContent(input.content ?? current.value.content) as JsonValue,
        robotsTxt: robotsText(input.robotsTxt === undefined ? current.value.robotsTxt : input.robotsTxt),
        createdAt: current.value.createdAt,
        updatedAt: now,
      };
      paginationCopy(next.content);
      const plan = await config.prepareSet(cmsSiteSeoConfigKey, { value: { ...next }, visibility: "private" }, "admin", current.version);
      await commitConfigPlans(database, [plan]);
      const saved = await readSiteSeo(config);
      if (!saved) throw new CmsNotFoundError("CMS SEO template not found");
      return presentSite(saved.value, saved.version);
    },
    async ensureSite(content: JsonValue, robotsTxt = defaultRobotsTxt) {
      const current = await readSiteSeo(config);
      if (current) return presentSite(current.value, current.version);
      await requireOperationalSite(database, undefined, config);
      const now = new Date().toISOString();
      const next: SiteSeoDocument = {
        schemaVersion,
        content: seoContent(content) as JsonValue,
        robotsTxt: robotsText(robotsTxt),
        createdAt: now,
        updatedAt: now,
      };
      await commitConfigPlans(database, [
        await config.prepareSet(cmsSiteSeoConfigKey, { value: { ...next }, visibility: "private" }),
      ]);
      const saved = await readSiteSeo(config);
      if (!saved) throw new CmsNotFoundError("CMS SEO template not found");
      return presentSite(saved.value, saved.version);
    },
    async listModules() {
      await requireOperationalSite(database, undefined, config);
      const pageKinds = cmsModuleKindsWithPages();
      if (!pageKinds.length) return [];
      const db = orm(database);
      const rows = await db
        .table("cms_modules")
        .as("module")
        .selectRaw(
          "module.id as module_id, module.key as module_key, module.name as module_name,\n            coalesce(seo.include_in_sitemap, 1) as include_in_sitemap, coalesce(seo.product_snippet_check, 1) as product_snippet_check, seo.content_json as content_json",
        )
        .joinRaw("left join cms_seo_modules seo on seo.module_id = module.id")
        .whereRaw(`module.type in (${pageKinds.map(() => "?").join(", ")})`)
        .orderByRaw("module.sort_order, module.key")
        .statement(...pageKinds)
        .all<ModuleSeoRow>();
      return rows.results.map(presentModule);
    },
    async saveModule(moduleIdInput: string, input: Record<string, unknown>) {
      await requireOperationalSite(database, undefined, config);
      const moduleId = uuid(moduleIdInput, "moduleId");
      const db = orm(database);
      const module = await db
        .table("cms_modules")
        .select("id", "type")
        .where("id", moduleId)
        .first<{ id: string; type: string }>();
      if (!module || !cmsModuleKindHasPages(module.type)) throw new CmsNotFoundError("CMS module not found");
      await writeModuleSeoSettings(database, moduleId, input);
      const current = await db.table("cms_seo_modules")
        .select("include_in_sitemap", "product_snippet_check", "content_json")
        .where("module_id", moduleId)
        .first<Pick<ModuleSeoRow, "include_in_sitemap" | "product_snippet_check" | "content_json">>();
      return {
        moduleId,
        includeInSitemap: current?.include_in_sitemap !== 0,
        productSnippetCheck: current?.product_snippet_check !== 0,
        content: current?.content_json ? jsonObject(current.content_json) : null,
      };
    },
    async writeModuleFlag(moduleId: string, includeInSitemap: boolean) {
      await writeModuleSeoSettings(database, moduleId, { includeInSitemap });
    },
    async deleteModule(moduleId: string) {
      const db = orm(database);
      await db.table("cms_seo_modules").where("module_id", moduleId).delete().run();
    },
    async listPages() {
      await requireOperationalSite(database, undefined, config);
      const db = orm(database);
      const rows = await db
        .table("cms_pages")
        .as("page")
        .selectRaw(
          "page.id as page_id, page.route_path, module.key as module_key, module.name as module_name,\n    coalesce(seo.include_in_sitemap, 1) as include_in_sitemap,\n    coalesce(seo.noindex, 0) as noindex,\n    seo.content_json as content_json",
        )
        .joinRaw("join cms_modules module on module.id = page.module_id")
        .joinRaw("left join cms_seo_pages seo on seo.page_id = page.id")
        .orderByRaw("module.sort_order, module.key, page.route_path")
        .getResult<PageSeoRow>();
      return rows.results.map(presentPage);
    },
    async readPage(pageIdInput: string) {
      await requireOperationalSite(database, undefined, config);
      const pageId = uuid(pageIdInput, "pageId");
      const db = orm(database);
      const row = await db
        .table("cms_pages")
        .as("page")
        .selectRaw(
          "page.id as page_id, page.route_path, module.key as module_key, module.name as module_name,\n    coalesce(seo.include_in_sitemap, 1) as include_in_sitemap,\n    coalesce(seo.noindex, 0) as noindex,\n    seo.content_json as content_json",
        )
        .joinRaw("join cms_modules module on module.id = page.module_id")
        .joinRaw("left join cms_seo_pages seo on seo.page_id = page.id")
        .whereRaw("page.id = ?", pageId)
        .first<PageSeoRow>();
      if (!row) throw new CmsNotFoundError("CMS page not found");
      return presentPage(row);
    },
    async savePage(pageIdInput: string, input: Record<string, unknown>) {
      await requireOperationalSite(database, undefined, config);
      const pageId = uuid(pageIdInput, "pageId");
      const db = orm(database);
      const page = await db.table("cms_pages").select("id").where("id", pageId).first<{ id: string }>();
      if (!page) throw new CmsNotFoundError("CMS page not found");
      const includeInSitemap = boolean(input.includeInSitemap, true);
      const noindex = boolean(input.noindex, false);
      const content = input.content === undefined
        ? await currentPageContent(database, pageId)
        : optionalContent(input.content);
      if (includeInSitemap && !noindex && !content) {
        const removal = db.table("cms_seo_pages").where("page_id", pageId).delete().statement();
        const { snapshotWorkMarker } = await commitPageSeo(database, pageId, removal);
        return { pageId, includeInSitemap: true, noindex: false, content: null, snapshotWorkMarker };
      }
      const write = db
        .table("cms_seo_pages")
        .insertValues(
          ["page_id", "include_in_sitemap", "noindex", "content_json"],
          "(?, ?, ?, ?)",
          pageId,
          includeInSitemap ? 1 : 0,
          noindex ? 1 : 0,
          content ? JSON.stringify(content) : null,
        )
        .onConflictRaw(
          "(page_id) do update set include_in_sitemap=excluded.include_in_sitemap, noindex=excluded.noindex, content_json=excluded.content_json",
        )
        .statement();
      const { snapshotWorkMarker } = await commitPageSeo(database, pageId, write);
      return { pageId, includeInSitemap, noindex, content, snapshotWorkMarker };
    },
    async copyPage(sourcePageId: string, targetPageId: string) {
      const db = orm(database);
      const page = await db
        .table("cms_seo_pages")
        .select("include_in_sitemap", "noindex", "content_json")
        .where("page_id", sourcePageId)
        .first<{ include_in_sitemap: number; noindex: number; content_json: string | null }>();
      if (page) {
        const db = orm(database);
        await db
          .table("cms_seo_pages")
          .insert({
            page_id: targetPageId,
            include_in_sitemap: page.include_in_sitemap,
            noindex: page.noindex,
            content_json: page.content_json,
          })
          .run();
      }
      const locales = await db
        .table("cms_seo_locales")
        .select("locale", "title", "description", "keywords", "image_json", "noindex")
        .where("page_id", sourcePageId)
        .getResult<LocaleRow>();
      for (const locale of locales.results) {
        const db = orm(database);
        await db
          .table("cms_seo_locales")
          .insert({
            page_id: targetPageId,
            locale: locale.locale,
            title: locale.title,
            description: locale.description,
            keywords: locale.keywords,
            image_json: locale.image_json,
            noindex: locale.noindex,
          })
          .run();
      }
    },
    async listLocales(pageIdInput: string) {
      await requireOperationalSite(database, undefined, config);
      const pageId = uuid(pageIdInput, "pageId");
      const db = orm(database);
      const page = await db.table("cms_pages").select("id").where("id", pageId).first();
      if (!page) throw new CmsNotFoundError("CMS page not found");
      const rows = await db
        .table("cms_seo_locales")
        .select("page_id", "locale", "title", "description", "keywords", "image_json", "noindex")
        .where("page_id", pageId)
        .orderBy("locale")
        .getResult<LocaleRow>();
      return rows.results.map(presentLocale);
    },
    async saveLocale(pageIdInput: string, input: Record<string, unknown>) {
      const site = await requireOperationalSite(database, undefined, config);
      const pageId = uuid(pageIdInput, "pageId");
      const locale = supportedSeoLocale(site.value.supportedLocales, input.locale);
      const db = orm(database);
      const page = await db.table("cms_pages").as("page")
        .selectRaw("page.id, coalesce(seo_locale.noindex, 0) as noindex")
        .joinRaw("left join cms_seo_locales seo_locale on seo_locale.page_id=page.id and seo_locale.locale=?", locale)
        .whereRaw("page.id=?", pageId).statement().first<{ id: string; noindex: number }>();
      if (!page) throw new CmsNotFoundError("CMS page not found");
      const title = optionalText(input.title, "title", 512);
      const description = optionalText(input.description, "description", 2000);
      const keywords = optionalText(input.keywords, "keywords", 500);
      const image = optionalImage(input.image);
      const noindex = boolean(input.noindex, false);
      const noindexValue = noindex ? 1 : 0;
      const scope = database.dialect === "sqlite" && locale !== site.value.defaultLocale.toLowerCase() && page.noindex === noindexValue
        ? { locale, siteVersion: site.version, noindex: noindexValue } : undefined;
      if (!title && !description && !keywords && !image && !noindex) {
        const removal = db
          .table("cms_seo_locales")
          .where("page_id", pageId)
          .where("locale", locale)
          .delete()
          .statement();
        const publication = await commitPageSeo(database, pageId, removal, scope);
        return { pageId, locale, deleted: true as const, ...publication };
      }
      const write = db
        .table("cms_seo_locales")
        .insertValues(
          ["page_id", "locale", "title", "description", "keywords", "image_json", "noindex"],
          "(?, ?, ?, ?, ?, ?, ?)",
          pageId,
          locale,
          title,
          description,
          keywords,
          image ? JSON.stringify(image) : null,
          noindexValue,
        )
        .onConflictRaw(
          "(page_id, locale) do update set title=excluded.title, description=excluded.description, keywords=excluded.keywords, image_json=excluded.image_json, noindex=excluded.noindex",
        )
        .statement();
      const publication = await commitPageSeo(database, pageId, write, scope);
      return { ...presentLocale({
        page_id: pageId,
        locale,
        title,
        description,
        keywords,
        image_json: image ? JSON.stringify(image) : null,
        noindex: noindexValue,
      }), ...publication };
    },
  };
}

export async function readSiteSeo(config: Config) {
  return readVersioned(config, cmsSiteSeoConfigKey, parseSiteSeoDocument);
}

function presentSite(value: SiteSeoDocument, version: number) {
  return {
    siteId: cmsSiteOwnerId,
    schemaVersion: value.schemaVersion,
    content: value.content,
    robotsTxt: value.robotsTxt,
    revision: version,
    createdAt: value.createdAt,
    updatedAt: value.updatedAt,
  };
}

type ModuleSeoRow = Readonly<{
  module_id: string;
  module_key: string;
  module_name: string;
  include_in_sitemap: number;
  product_snippet_check: number;
  content_json: string | null;
}>;

type PageSeoRow = Readonly<{
  page_id: string;
  route_path: string;
  module_key: string;
  module_name: string;
  include_in_sitemap: number;
  noindex: number;
  content_json: string | null;
}>;

type LocaleRow = Readonly<{
  page_id: string;
  locale: string;
  title: string | null;
  description: string | null;
  keywords: string | null;
  image_json: string | null;
  noindex: number;
}>;

function presentModule(row: ModuleSeoRow) {
  return {
    moduleId: row.module_id,
    moduleKey: row.module_key,
    moduleName: row.module_name,
    includeInSitemap: Number(row.include_in_sitemap) !== 0,
    productSnippetCheck: Number(row.product_snippet_check) !== 0,
    content: row.content_json ? jsonObject(row.content_json) : null,
  };
}

const pageSeoSelect = `select page.id as page_id, page.route_path, module.key as module_key, module.name as module_name,
    coalesce(seo.include_in_sitemap, 1) as include_in_sitemap,
    coalesce(seo.noindex, 0) as noindex,
    seo.content_json as content_json
  from cms_pages page
  join cms_modules module on module.id = page.module_id
  left join cms_seo_pages seo on seo.page_id = page.id`;

function presentPage(row: PageSeoRow) {
  return {
    pageId: row.page_id,
    routePath: row.route_path,
    moduleKey: row.module_key,
    moduleName: row.module_name,
    includeInSitemap: Number(row.include_in_sitemap) !== 0,
    noindex: Number(row.noindex) === 1,
    content: row.content_json ? jsonObject(row.content_json) : null,
  };
}

function presentLocale(row: LocaleRow) {
  return {
    pageId: row.page_id,
    locale: row.locale,
    title: row.title,
    description: row.description,
    keywords: row.keywords,
    image: row.image_json ? jsonObject(row.image_json) : null,
    noindex: Number(row.noindex) === 1,
  };
}

async function writeModuleSeoSettings(database: Database, moduleId: string, input: Record<string, unknown>) {
  const updates: string[] = [];
  if (input.includeInSitemap !== undefined) updates.push("include_in_sitemap=excluded.include_in_sitemap");
  if (input.productSnippetCheck !== undefined) updates.push("product_snippet_check=excluded.product_snippet_check");
  if (input.content !== undefined) updates.push("content_json=excluded.content_json");
  if (!updates.length) return;
  const content = optionalContent(input.content);
  const db = orm(database);
  const upsert = db.table("cms_seo_modules")
    .insertValues(
      ["module_id", "include_in_sitemap", "product_snippet_check", "content_json"],
      "(?, ?, ?, ?)",
      moduleId,
      boolean(input.includeInSitemap, true) ? 1 : 0,
      boolean(input.productSnippetCheck, true) ? 1 : 0,
      content ? JSON.stringify(content) : null,
    )
    .onConflictRaw("(module_id) do update set " + updates.join(", "))
    .statement();
  const removeDefaults = db.table("cms_seo_modules")
    .deleteFrom()
    .whereRaw("module_id=? and include_in_sitemap=1 and product_snippet_check=1 and content_json is null", moduleId)
    .statement();
  await database.batch([upsert, removeDefaults]);
}

async function currentPageContent(database: Database, pageId: string) {
  const db = orm(database);
  const row = await db
    .table("cms_seo_pages")
    .select("content_json")
    .where("page_id", pageId)
    .first<{ content_json: string | null }>();
  return row?.content_json ? jsonObject(row.content_json) : null;
}

function supportedSeoLocale(supportedLocales: readonly string[], value: unknown) {
  const locale = text(value, "locale", 35)?.toLowerCase();
  if (!locale || !/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/.test(locale)) throw new CmsValidationError("Invalid locale");
  if (!supportedLocales.some(item => item.toLowerCase() === locale)) {
    throw new CmsValidationError("CMS SEO locale must be supported by the site");
  }
  return locale;
}

export function seoContent(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new CmsValidationError("Invalid SEO content");
  const title = (value as Record<string, unknown>).title;
  if (typeof title !== "string" || !title.trim() || title.length > 512) throw new CmsValidationError("SEO content requires title");
  if (JSON.stringify(value).length > 400_000) throw new CmsValidationError("SEO content is too large");
  return value as Record<string, unknown>;
}

function optionalContent(value: unknown) {
  if (value == null || value === "") return null;
  return seoContent(value);
}

function robotsText(value: unknown) {
  if (typeof value !== "string" || !value.trim()) throw new CmsValidationError("Invalid robotsTxt");
  const normalized = value.endsWith("\n") ? value : `${value}\n`;
  if (normalized.length > 8000) throw new CmsValidationError("Invalid robotsTxt");
  return normalized;
}

function optionalText(value: unknown, field: string, max: number) {
  if (value == null || value === "") return null;
  return text(value, field, max) ?? null;
}

function optionalImage(value: unknown) {
  if (value == null || value === "") return null;
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new CmsValidationError("Invalid image");
  const record = value as Record<string, unknown>;
  if (typeof record.id !== "string" || !record.id.trim()) throw new CmsValidationError("Invalid image");
  const image: Record<string, string> = { id: record.id.trim() };
  if (record.reference != null && record.reference !== "") {
    if (typeof record.reference !== "string") throw new CmsValidationError("Invalid image");
    image.reference = record.reference;
  }
  return image;
}

function jsonObject(value: string) {
  try {
    const parsed = JSON.parse(value) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

function revision(value: unknown) {
  const result = Number(value);
  if (!Number.isSafeInteger(result) || result < 1) throw new CmsValidationError("Invalid expectedRevision");
  return result;
}
