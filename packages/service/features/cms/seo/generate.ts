import { fromExpression } from "@platform/database/clauses.ts";
import { orm } from "@platform/database/builder.ts";
import { expr } from "@platform/database/expression.ts";
import type { JsonValue } from "@platform/schema/index.ts";
import type { AI } from "../../../common/ai/contracts.ts";
import type { Translation } from "../../../common/translation/contracts.ts";
import { AIError } from "../../../common/ai/service.ts";
import type { Database } from "@platform/capability/contracts.ts";
import { fieldPlainText } from "../field/owner-translation.ts";
import { CmsNotFoundError, CmsValidationError, uuid } from "../shared.ts";
import { requireOperationalSite } from "../site/lifecycle.ts";
import { readSiteFields } from "../site/fields.ts";
import type { ModelFields } from "../entry/model-fields.ts";
import { readFixedOwnerValues } from "../entry/fixed-owner-service.ts";
import { readEntryStorage } from "../entry/entity-layout.ts";
import { seoGenerateAgent } from "./agent.ts";

const fieldLimit = 24;
const fieldChars = 800;
const sourceChars = 12_000;
const titleLimit = 512;
const descriptionLimit = 2000;
const keywordsLimit = 500;
const generateTimeoutMs = 60_000;

export type GeneratedSeoLocale = Readonly<{
  locale: string;
  title: string;
  description: string;
  keywords: string;
}>;

type SourceField = Readonly<{
  id: string;
  key: string;
  type: string;
  localized: boolean;
  text: string;
  value: JsonValue;
}>;

export async function generatePageSeoLocales(
  database: Database,
  ai: Pick<AI, "run">,
  input: Readonly<{ pageId: string; locales?: readonly string[] }>,
  translation?: Translation,
): Promise<{ locales: GeneratedSeoLocale[] }> {
  const pageId = uuid(input.pageId, "pageId");
  const site = await requireOperationalSite(database);
  const db = orm(database);
  const page = await db
    .table("cms_pages")
    .as("page")
    .project(
      expr.col("page.route_path"),
      expr.col("page.remark"),
      { expression: expr.col("module.id"), as: "module_id" },
      { expression: expr.col("module.key"), as: "module_key" },
      { expression: expr.col("module.name"), as: "module_name" },
    )
    .join("cms_modules", "module", expr.eq(expr.col("module.id"), expr.col("page.module_id")))
    .where(expr.eq(expr.col("page.id"), pageId))
    .limit(1)
    .first<{
      route_path: string;
      remark: string | null;
      module_id: string;
      module_key: string;
      module_name: string;
    }>();
  if (!page) throw new CmsNotFoundError("CMS page not found");
  const storage = await readEntryStorage(database, page.module_id);
  const layout = storage?.layout;
  const entry = layout ? await db
    .table(fromExpression(`"${layout.table.replaceAll('"', '""')}"`))
    .selectRaw("id")
    .whereRaw("page_id=?")
    .limitRaw("1")
    .statement(pageId)
    .first<{ id: string }>() : null;
  const locales = requestedLocales(site.value.supportedLocales, input.locales);
  const [source, sourceSeo] = await Promise.all([
    readSource(database, entry?.id ?? null, layout?.schema, locales, site.value.defaultLocale, translation),
    db.table("cms_seo_locales")
      .select("title", "description")
      .where("page_id", pageId)
      .where("locale", site.value.defaultLocale.toLowerCase())
      .first<{ title: string | null; description: string | null }>(),
  ]);
  const comparisons = await Promise.all(locales.map(async (locale) => {
    const db = orm(database);
    const rows = await db
      .table("cms_pages")
      .as("p")
      .project(
        { expression: expr.col("p.route_path"), as: "path" },
        expr.col("s.title"),
        expr.col("s.description"),
      )
      .join("cms_seo_locales", "s", expr.eq(expr.col("s.page_id"), expr.col("p.id")))
      .where(
        expr.all(
          expr.eq(expr.col("p.module_id"), page.module_id),
          expr.ne(expr.col("p.id"), pageId),
          expr.eq(expr.col("s.locale"), locale),
          expr.any(
            expr.not(expr.isNull(expr.col("s.title"))),
            expr.not(expr.isNull(expr.col("s.description"))),
          ),
        ),
      )
      .orderByExpression(expr.col("p.route_path"))
      .orderByExpression(expr.col("p.id"))
      .limit(3)
      .getResult<{ path: string; title: string | null; description: string | null }>();
    return rows.results.map(row => ({ locale, path: row.path, title: clip(row.title, 120), description: clip(row.description, 240) }));
  }));
  const comparisonPages = comparisons.flat();
  const fields = { site: source.site, entry: source.entry };
  const inputPage = {
    ...(comparisonPages.length ? { comparisonPages } : {}),
    locales,
    page: {
      routePath: page.route_path,
      moduleName: page.module_name,
      moduleKey: page.module_key,
      remark: clip(page.remark, 500) || null,
      defaultLocale: site.value.defaultLocale,
      ...(sourceSeo?.title || sourceSeo?.description ? { sourceSeo } : {}),
      fields,
      ...(Object.keys(source.localeFields).length ? { localeFields: source.localeFields } : {}),
    },
  };
  const signal = AbortSignal.timeout(generateTimeoutMs);
  const run = async (duplicateFields?: { locale: string; field: string; text: string }[]) => {
    const result = await ai.run({
      agent: seoGenerateAgent,
      prompt: JSON.stringify({ ...inputPage, ...(duplicateFields ? { duplicateFields } : {}) }),
      signal,
    });
    return readGeneratedLocales(result.json, locales);
  };
  try {
    const generated = await run();
    const collisions = generated.flatMap(item => {
      const neighbors = comparisonPages.filter(page => page.locale === item.locale);
      return (["title", "description"] as const).flatMap(field =>
        item[field] && neighbors.some(page => page[field].toLowerCase() === item[field].toLowerCase())
          ? [{ locale: item.locale, field, text: item[field] }]
          : []);
    });
    if (!collisions.length) return { locales: generated };
    const revised = await run(collisions);
    return { locales: generated.map((item, index) => {
      const copy = { ...item };
      for (const collision of collisions.filter(row => row.locale === item.locale)) {
        copy[collision.field] = revised[index]![collision.field] || copy[collision.field];
      }
      return copy;
    }) };
  } catch (error) {
    if (error instanceof AIError) throw new CmsValidationError(error.message);
    if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
      throw new CmsValidationError("SEO generation timed out");
    }
    throw error;
  }
}

function requestedLocales(supported: readonly string[], input: readonly string[] | undefined) {
  const byLower = new Map(supported.map((locale) => [locale.toLowerCase(), locale]));
  const source = input?.length ? input : supported;
  const result: string[] = [];
  const seen = new Set<string>();
  for (const item of source) {
    const locale = byLower.get(item.trim().toLowerCase());
    if (!locale) throw new CmsValidationError("CMS SEO locale must be supported by the site");
    if (seen.has(locale)) continue;
    seen.add(locale);
    result.push(locale);
  }
  if (!result.length) throw new CmsValidationError("Invalid locale");
  return result;
}

async function readSource(database: Database, entryId: string | null, fixed: ModelFields | undefined, locales: readonly string[], defaultLocale: string, translation?: Translation) {
  const site = await readSiteFields(database);
  const siteFields: SourceField[] = [];
  const entryFields: SourceField[] = [];
  if (site) siteFields.push(...modelSourceFields(site.snapshot.schema, site.snapshot.fields));
  if (fixed && entryId) {
    const source = await readFixedOwnerValues(database, { ownerType: "siteModuleEntry", ownerId: entryId });
    entryFields.push(...modelSourceFields(fixed, source.fields));
  }
  const localeFields: Record<string, Record<string, string>> = {};
  const localized = entryFields.filter((field) => field.localized);
  for (const locale of locales) {
    if (locale.toLowerCase() === defaultLocale.toLowerCase() || !localized.length) continue;
    const fixedValues = fixed && entryId ? (await readFixedOwnerValues(database, { ownerType: "siteModuleEntry", ownerId: entryId, locale }, translation)).fields : undefined;
    const written: SourceField[] = [];
    for (const field of localized) {
      const value = fixedValues?.[field.key] as JsonValue | undefined;
      if (value === undefined || value === null) continue;
      const text = clip(fieldPlainText(field.type, value), fieldChars);
      if (!text || text === field.text) continue;
      written.push({ ...field, text, value });
    }
    const packed = packFields(written);
    if (Object.keys(packed).length) localeFields[locale] = packed;
  }
  return {
    site: packFields(siteFields),
    entry: packFields(entryFields),
    localeFields,
  };
}

function modelSourceFields(schema: ModelFields, values: Readonly<Record<string, unknown>>): SourceField[] {
  return schema.fields.flatMap(field => {
    const value = values[field.key] as JsonValue | undefined;
    if (value == null) return [];
    const text = clip(fieldPlainText(field.type, value), fieldChars);
    return text ? [{ id: field.key, key: field.key, type: field.type, localized: field.locale, text, value }] : [];
  });
}

function packFields(fields: readonly SourceField[]) {
  const grouped = new Map<string, string[]>();
  for (const field of fields) {
    const current = grouped.get(field.key) ?? [];
    current.push(field.text);
    grouped.set(field.key, current);
  }
  const packed: Record<string, string> = {};
  let total = 0;
  for (const [key, parts] of grouped) {
    if (Object.keys(packed).length >= fieldLimit) break;
    const text = clip(parts.join("\n"), fieldChars);
    if (!text || total + text.length > sourceChars) continue;
    packed[key] = text;
    total += text.length;
  }
  return packed;
}

function readGeneratedLocales(value: JsonValue | undefined, requested: readonly string[]) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new CmsValidationError("SEO agent returned an unexpected result");
  }
  const locales = (value as { locales?: unknown }).locales;
  if (!Array.isArray(locales)) throw new CmsValidationError("SEO agent returned an unexpected result");
  const wanted = new Map(requested.map((locale) => [locale.toLowerCase(), locale]));
  const found = new Map<string, GeneratedSeoLocale>();
  for (const item of locales) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;
    const code = typeof record.locale === "string" ? record.locale.trim().toLowerCase() : "";
    const locale = wanted.get(code);
    if (!locale || found.has(locale)) continue;
    found.set(locale, {
      locale,
      title: clip(record.title, titleLimit),
      description: clip(record.description, descriptionLimit),
      keywords: clip(record.keywords, keywordsLimit),
    });
  }
  if (requested.some((locale) => !found.has(locale))) {
    throw new CmsValidationError("SEO agent did not return every language");
  }
  return requested.map((locale) => found.get(locale)!);
}

function clip(value: unknown, max: number) {
  if (typeof value !== "string") return "";
  const text = value.replace(/\s+/g, " ").trim();
  if (text.length <= max) return text;
  return text.slice(0, max).trim();
}
