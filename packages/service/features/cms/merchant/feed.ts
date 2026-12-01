import { orm } from "@platform/database/builder.ts";
import { createModuleCatalogReader } from "../module/service.ts";
import { cmsModuleKindsWithPages } from "@service/features/cms/contract/module-kind.ts";
import type { MerchantDocument } from "@service/features/cms/contract/merchant-xml.ts";
import type { SiteLocaleRouting } from "@service/features/cms/contract/locale-routing.ts";
import { publicLocalePath } from "@service/features/cms/contract/locale-url.ts";
import { renderSeoTemplateValue } from "@service/features/cms/contract/template.ts";
import type { Cache, Database } from "@platform/capability/contracts.ts";
import type { Config } from "../../../common/config/contracts.ts";
import type { Translation } from "../../../common/translation/contracts.ts";
import { overlayLocalizedFields, presentFields, readFields, uniqueOwners, type FieldOwner, type FieldRow } from "../page/fields.ts";
import { collectKnownFieldRefs } from "../page/ref-scan.ts";
import { resolvePublicRefs } from "../page/ref-type.ts";
import type { PublicRefs } from "../value/resources.ts";
import { cmsTypeCatalog } from "../type-registry.ts";
import { cmsConfigFrom, merchantConfigKey } from "../site/document.ts";
import { parseMerchantTemplate, type MerchantTemplate } from "./template.ts";
import { entryTableForModule, readEntryRows } from "../entry/entity-lookup.ts";

function cmsTypes() {
  return cmsTypeCatalog();
}

const availabilities = new Set(["in_stock", "out_of_stock", "preorder", "backorder"]);
const absoluteHttp = /^https?:\/\//i;

export type MerchantHost = Readonly<{
  siteId: string;
  domainLocale: string | null;
  defaultLocale: string;
  defaultCurrency: string;
  supportedLocales: readonly string[];
  localeRouting: SiteLocaleRouting;
}>;

type FeedEntry = Readonly<{
  entryId: string;
  routePath: string;
  parentEntryId: string | null;
  parentModuleId: string | null;
  pageId: string;
}>;

export function merchantModuleKey(path: string) {
  return /^\/merchant-([a-z][a-z0-9]*(?:[.-][a-z0-9]+)*)\.xml$/.exec(path)?.[1];
}

export function merchantLocaleAllowed(host: MerchantHost, locale: string) {
  const language = locale.trim().toLowerCase();
  if (!host.supportedLocales.map((item) => item.toLowerCase()).includes(language)) return false;
  if (host.localeRouting !== "host") return true;
  return language === unprefixedLocale(host);
}

export async function readMerchantFeed(input: Readonly<{
  database: Database;
  cache?: Cache;
  config?: Config;
  translation?: Translation;
  host: MerchantHost;
  origin: string;
  locale: string;
  moduleKey: string;
  publicStorageBase?: string;
}>): Promise<MerchantDocument | undefined> {
  const locale = input.locale.trim().toLowerCase();
  if (!merchantLocaleAllowed(input.host, locale)) return undefined;
  const loaded = await loadModule(input.database, input.moduleKey, input.config);
  if (!loaded) return undefined;
  const unprefixed = unprefixedLocale(input.host);
  const channel = {
    title: loaded.moduleName,
    link: `${input.origin}${publicLocalePath("/", locale, unprefixed)}`,
    description: loaded.moduleName,
  };
  if (loaded.fieldKeys && (outputNeedsMissingField(loaded.template.price, loaded.fieldKeys) || outputNeedsMissingField(loaded.template.availability, loaded.fieldKeys))) {
    return { channel, items: [] };
  }
  const entries = await loadEntries(input.database, loaded.moduleId, locale);
  const owners = feedOwners(input.host.siteId, loaded.moduleId, entries);
  const moduleCatalog = createModuleCatalogReader(input.database, input.cache);
  const fields = owners.length
    ? await readFields(input.database, uniqueOwners(owners), input.cache, undefined, moduleCatalog)
    : [];
  await overlayLocalizedFields(input.database, input.translation, {
    siteId: input.host.siteId,
    defaultLocale: input.host.defaultLocale,
    supportedLocales: input.host.supportedLocales,
  }, locale, fields);
  const itemContext = (entry: FeedEntry, refs: PublicRefs | undefined) => ({
    entry: { id: entry.entryId, fields: scopedFields(fields, "entry", entry.entryId) },
    parentEntry: entry.parentEntryId ? { id: entry.parentEntryId, fields: scopedFields(fields, "parentEntry", entry.parentEntryId) } : null,
    module: { key: loaded.moduleKey, name: loaded.moduleName },
    site: { defaultCurrency: input.host.defaultCurrency },
    route: { canonical: `${input.origin}${publicLocalePath(entry.routePath, locale, unprefixed)}` },
    ...(refs ? { refs } : {}),
  });
  const ready = entries.filter((entry) => renderItem(loaded.template, itemContext(entry, undefined), input.origin, input.host.defaultCurrency, false));
  if (!ready.length) return { channel, items: [] };
  const types = cmsTypes();
  const selected = fieldsForEntries(fields, ready);
  const refs = await resolvePublicRefs({
    database: input.database,
    cache: input.cache,
    translation: input.translation,
    host: {
      siteId: input.host.siteId,
      defaultLocale: input.host.defaultLocale,
      supportedLocales: input.host.supportedLocales,
    },
    locale,
    catalog: types,
    moduleCatalog,
    ...(input.publicStorageBase ? { publicStorageBase: input.publicStorageBase } : {}),
    initial: selected.flatMap((field) => collectKnownFieldRefs(field.value, field.fieldType, types.embeds, types.matches)),
  });
  const seen = new Set<string>();
  const items = ready.flatMap((entry) => {
    const item = renderItem(loaded.template, itemContext(entry, refs.refs), input.origin, input.host.defaultCurrency);
    const id = item?.id[0];
    if (!item || !id || seen.has(id)) return [];
    seen.add(id);
    return [item];
  });
  return { channel, items };
}

async function loadModule(database: Database, moduleKey: string, config = cmsConfigFrom(database)) {
  const pageKinds = cmsModuleKindsWithPages();
  if (!pageKinds.length) return undefined;
  const db = orm(database);
  const row = await db
    .table("cms_modules")
    .as("module")
    .selectRaw(
      "module.id as module_id, module.key as module_key, module.name as module_name, module.fixed_schema_json as fixed_schema_json",
    )
    .whereRaw(
      `module.key = ? and module.status = 'active' and module.type in (${pageKinds.map(() => "?").join(", ")}) and module.visibility = 'public'`,
    )
    .statement(moduleKey, ...pageKinds)
    .first<{
      module_id: string;
      module_key: string;
      module_name: string;
      fixed_schema_json: string;
    }>();
  if (!row) return undefined;
  const record = await config.get(merchantConfigKey(row.module_id));
  if (!record) return undefined;
  return {
    moduleId: row.module_id,
    moduleKey: row.module_key,
    moduleName: row.module_name || row.module_key,
    template: parseMerchantTemplate(record.value),
    fieldKeys: entryFieldKeys(row.fixed_schema_json),
  };
}

const fieldExpression = /^\{\{\s*entry\.fields\.([A-Za-z0-9_-]+)\s*(?:\|([^}]*))?\}\}$/;

function entryFieldKeys(raw: string): ReadonlySet<string> | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
  const properties = (parsed as { entryProperties?: unknown }).entryProperties;
  if (!Array.isArray(properties)) return undefined;
  const keys = new Set<string>();
  for (const property of properties) {
    if (!property || typeof property !== "object" || Array.isArray(property)) continue;
    const key = (property as { key?: unknown }).key;
    if (typeof key === "string") keys.add(key);
  }
  return keys;
}

function outputNeedsMissingField(source: string | undefined, keys: ReadonlySet<string>) {
  if (source === undefined) return true;
  const match = fieldExpression.exec(source.trim());
  const fieldKey = match?.[1];
  if (!fieldKey) return false;
  const filters = match?.[2] ?? "";
  if (filters.split("|").some((segment) => segment.trim() === "default" || segment.trim().startsWith("default:"))) return false;
  return !keys.has(fieldKey);
}

async function loadEntries(database: Database, moduleId: string, locale: string) {
  const table = await entryTableForModule(database, moduleId);
  if (!table) return [];
  const db = orm(database);
  const rows = await db
    .table("cms_pages")
    .as("page")
    .selectRaw(
      "page.id as page_id, page.route_path as route_path, entry.id as entry_id, entry.parent_entry_id as parent_entry_id",
    )
    .joinRaw(
      `join ${table.quoted} entry on entry.page_id = page.id and entry.module_id=page.module_id and entry.status = 'active'`,
    )
    .joinRaw("left join cms_seo_modules seo_module on seo_module.module_id = page.module_id")
    .joinRaw("left join cms_seo_pages seo_page on seo_page.page_id = page.id")
    .whereRaw(
      "page.module_id = ? and page.status = 'active'\n        and coalesce(seo_module.include_in_sitemap, 1) = 1\n        and coalesce(seo_page.include_in_sitemap, 1) = 1\n        and coalesce(seo_page.noindex, 0) = 0",
    )
    .orderByRaw("page.route_path, entry.id")
    .statement(moduleId)
    .all<{
      page_id: string;
      route_path: string;
      entry_id: string;
      parent_entry_id: string | null;
    }>();
  const parents = await readEntryRows(database, rows.results.flatMap((row) => row.parent_entry_id ? [row.parent_entry_id] : []));
  const pageIds = [...new Set(rows.results.map((row) => row.page_id))];
  const blocked = new Set<string>();
  for (let offset = 0; offset < pageIds.length; offset += 98) {
    const chunk = pageIds.slice(offset, offset + 98);
    const db = orm(database);
    const locales = await db
      .table("cms_seo_locales")
      .select("page_id")
      .where("noindex", 1)
      .where("locale", locale)
      .whereIn("page_id", chunk)
      .getResult<{ page_id: string }>();
    for (const row of locales.results) blocked.add(row.page_id);
  }
  return rows.results.flatMap((row): FeedEntry[] => blocked.has(row.page_id) ? [] : [{
    entryId: row.entry_id,
    routePath: row.route_path,
    parentEntryId: row.parent_entry_id,
    parentModuleId: row.parent_entry_id ? String(parents.get(row.parent_entry_id)?.module_id ?? "") || null : null,
    pageId: row.page_id,
  }]);
}

function feedOwners(siteId: string, moduleId: string, entries: readonly FeedEntry[]): FieldOwner[] {
  const owners: FieldOwner[] = [
    { ownerId: siteId, scope: "site" },
    { moduleId: moduleId, ownerId: moduleId, scope: "module" },
  ];
  for (const entry of entries) {
    owners.push({ moduleId: moduleId, ownerId: entry.entryId, scope: "entry" });
    if (entry.parentEntryId && entry.parentModuleId) {
      owners.push({ moduleId: entry.parentModuleId, ownerId: entry.parentEntryId, scope: "parentEntry" });
    }
  }
  return owners;
}

function fieldsForEntries(fields: readonly FieldRow[], entries: readonly FeedEntry[]) {
  const entryIds = new Set(entries.map((entry) => entry.entryId));
  const parentIds = new Set(entries.flatMap((entry) => entry.parentEntryId ? [entry.parentEntryId] : []));
  return fields.filter((field) => {
    if (field.scope === "entry") return entryIds.has(field.ownerId);
    if (field.scope === "parentEntry") return parentIds.has(field.ownerId);
    return true;
  });
}

function scopedFields(fields: readonly FieldRow[], scope: FieldRow["scope"], ownerId: string) {
  const presented = presentFields(fields.filter((field) => field.scope === scope && field.ownerId === ownerId));
  const record = presented[scope];
  return record && typeof record === "object" && !Array.isArray(record) ? record : {};
}

function renderItem(template: MerchantTemplate, context: object, origin: string, currency: string, checkImage = true) {
  let rendered: unknown;
  try {
    rendered = renderSeoTemplateValue(template, context, origin);
  } catch {
    return undefined;
  }
  if (!rendered || typeof rendered !== "object" || Array.isArray(rendered)) return undefined;
  const record = rendered as Record<string, unknown>;
  const item: Record<string, string[]> = {};
  for (const [key, value] of Object.entries(record)) {
    if (key === "price") {
      const price = formatPrice(value, currency);
      if (!price) return undefined;
      item.price = [price];
      continue;
    }
    if (key === "availability") {
      const availability = typeof value === "string" ? value.trim() : "";
      if (!availabilities.has(availability)) return undefined;
      item.availability = [availability];
      continue;
    }
    const texts = textValues(value);
    if (texts.length) item[key] = texts;
  }
  const id = item.id?.[0] ?? "";
  const title = item.title?.[0] ?? "";
  const description = item.description?.[0] ?? "";
  const link = item.link?.[0] ?? "";
  const image = item.image_link?.[0] ?? "";
  if (!id || id.length > 50 || !title || [...title].length > 150 || !description || [...description].length > 5000) return undefined;
  if (!item.price?.[0] || !item.availability?.[0]) return undefined;
  if (!absoluteHttp.test(link)) return undefined;
  if (checkImage && (!absoluteHttp.test(image) || item.image_link?.some((value) => !absoluteHttp.test(value)))) return undefined;
  return item;
}

function formatPrice(value: unknown, currency: string) {
  const code = currency.trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(code)) return undefined;
  const amount = typeof value === "number" ? value : typeof value === "string" && /^\d+(?:\.\d+)?$/.test(value.trim()) ? Number(value) : undefined;
  if (amount === undefined || !Number.isFinite(amount) || amount < 0) return undefined;
  return `${amount.toFixed(2)} ${code}`;
}

function textValues(value: unknown): string[] {
  if (typeof value === "string") return value.trim() ? [value.trim()] : [];
  if (typeof value === "number" && Number.isFinite(value)) return [String(value)];
  if (Array.isArray(value)) return value.flatMap((item) => textValues(item));
  return [];
}

export function merchantFeedHost(input: Readonly<{
  domainLocale: string | null;
  defaultLocale: string;
  defaultCurrency: string;
  supportedLocales: readonly string[];
  localeRouting: SiteLocaleRouting;
  siteId: string;
}>): MerchantHost {
  return {
    siteId: input.siteId,
    domainLocale: input.domainLocale,
    defaultLocale: input.defaultLocale.toLowerCase(),
    defaultCurrency: input.defaultCurrency.toUpperCase(),
    supportedLocales: input.supportedLocales.map((item) => item.toLowerCase()),
    localeRouting: input.localeRouting,
  };
}

function unprefixedLocale(host: MerchantHost) {
  const supported = host.supportedLocales.map((item) => item.toLowerCase());
  const domain = host.domainLocale?.trim().toLowerCase() ?? "";
  if (domain && supported.includes(domain)) return domain;
  return host.defaultLocale.toLowerCase();
}
