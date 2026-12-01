import type { Database, DatabaseStatement } from "@platform/capability/contracts.ts";
import { orm } from "@platform/database/builder.ts";
import { maxEntityReadBatchStatements } from "../../../common/database/limits.ts";
import type { RequestContext } from "../../../common/route/controller.ts";
import { defineValidator } from "../../../common/route/validator.ts";
import { cmsModuleKindsWithPages } from "../contract/module-kind.ts";
import { entityTableName } from "../entry/entity-lookup.ts";
import { entityTableExistsSql } from "../entry/entity-presence.ts";
import { parseModelFields } from "../entry/fixed-config.ts";
import { isModelFieldSearchable, normalizeSearchText } from "../entry/fixed-search.ts";
import { keywordModuleSchema } from "./keyword-module-schema.ts";
import { readSiteRecord } from "../site/document.ts";

const input = defineValidator(s => s.object({
  keyword: s.single(s.string().trim().min(1).max(100)), page: s.single(s.coerce.integer().min(1)).default(1),
}));
const pageSize = 20;
type Match = { path: string; locale: string; title: string | null; module: string };
type Module = { id: string; key: string; name: string; fixed_schema_json: string };

export async function findKeywordPages(database: Database, keyword: string, page: number, locales: readonly string[], defaultLocale: string) {
  const db = orm(database);
  const kinds = cmsModuleKindsWithPages();
  const modules = await db.table("cms_modules").selectRaw("id,key,name," + keywordModuleSchema(database.dialect))
    .whereRaw("status='active' and visibility='public' and type in (" + kinds.map(() => "?").join(",") + ")", ...kinds)
    .whereRaw(entityTableExistsSql()).orderByRaw("key").get<Module>();
  const needle = normalizeSearchText(keyword);
  const localeSource = database.dialect === "postgres" ? "jsonb_array_elements_text(cast(? as jsonb)) as lang(value)"
    : database.dialect === "mysql" ? "json_table(?, '$[*]' columns(value varchar(35) path '$')) lang" : "json_each(?) lang";
  const queries = modules.map(module => {
    const keys = module.fixed_schema_json === "{}" ? [] : parseModelFields(module.fixed_schema_json, module.key, "entry").fields
      .filter(field => field.definition.visibility !== "private" && isModelFieldSearchable(field)).map(field => field.key);
    const table = db.table(entityTableName(module).table).as("e");
    return (select: string) => table.selectRaw(select)
      .joinRaw("join cms_pages p on p.id=e.page_id and p.module_id=e.module_id and p.status='active'")
      .joinRaw("cross join " + localeSource, JSON.stringify(locales.map(locale => locale.toLowerCase())))
      .joinRaw("left join cms_seo_locales seo on seo.page_id=p.id and lower(seo.locale)=lang.value")
      .whereRaw("e.module_id=? and e.status='active'", module.id)
      .whereRaw(`(instr(lower(seo.title),?)>0 or instr(lower(seo.description),?)>0 or instr(lower(seo.keywords),?)>0
        or ((lang.value=? or e.translation_generation=e.translation_applied) and exists (
          select 1 from cms_index_search s where s.owner_id=e.id and s.locale=lang.value
          and s.field_key in (${keys.map(() => "?").join(",") || "null"}) and instr(s.search_text,?)>0)))`,
        needle, needle, needle, defaultLocale.toLowerCase(), ...keys, needle);
  });
  let total = 0;
  const pages: { module: string; statement: DatabaseStatement }[] = [];
  for (let i = 0; i < queries.length; i += maxEntityReadBatchStatements) {
    const counts = await database.batch(queries.slice(i, i + maxEntityReadBatchStatements).map(q => q("count(*) as n").statement()));
    for (const [j, result] of counts.entries()) {
      const n = Number((result.results?.[0] as { n: number }).n);
      const start = Math.max(0, (page - 1) * pageSize - total);
      const end = Math.min(n, page * pageSize - total);
      if (end > start) pages.push({ module: modules[i+j]!.name, statement: queries[i+j]!("p.route_path as path, lang.value as locale, seo.title")
        .orderByRaw("p.route_path,lang.value").limitRaw(end-start).offsetRaw(start).statement() });
      total += n;
    }
  }
  const items: Match[] = [];
  if (pages.length) {
    const results = await database.batch(pages.map(p => p.statement));
    results.forEach((result, i) => {
      for (const row of result.results as Omit<Match,"module">[]) items.push({ ...row, module: pages[i]!.module });
    });
  }
  return { items, total, pageSize };
}

export async function keywordPages(ctx: RequestContext) {
  const { keyword, page } = ctx.parse(input, ctx.query, "query");
  const site = (await readSiteRecord(await ctx.app.config()))?.value;
  if (!site) return ctx.json({ items: [], total: 0, pageSize });
  return ctx.json(await findKeywordPages(await ctx.app.database(), keyword, page, site.supportedLocales, site.defaultLocale));
}
