import { cmsModuleKindHasPages } from "@service/features/cms/contract/module-kind.ts";
import { publicRoutePathSql } from "../public-path.ts";
import { CmsValidationError } from "../shared.ts";

export function pageEntryPredicate(
  field: string,
  operator: string,
  value: unknown,
  parameters: unknown[],
  module: Readonly<{ type: string; route_prefix: string }>,
) {
  if (field === "pagePath") {
    if (operator !== "contains" || typeof value !== "string") {
      throw new CmsValidationError(`Query filter is not allowed: pagePath.${operator}`);
    }
    const path = value.trim().toLowerCase();
    if (!path || path.length > 512) throw new CmsValidationError("Invalid pagePath filter");
    if (!cmsModuleKindHasPages(module.type)) return "1=0";
    const orphanSql = publicRoutePathSql("?", "('/' || entry.id)");
    parameters.push(
      path,
      ...Array(orphanSql.split("?").length - 1).fill(module.route_prefix),
      path,
    );
    return `(exists (select 1 from cms_pages page where page.id=entry.page_id and instr(lower(page.route_path),?)>0) or (entry.page_id is null and instr(lower(${orphanSql}),?)>0))`;
  }
  if (field === "includeInSitemap") {
    if (operator !== "eq" || typeof value !== "boolean") {
      throw new CmsValidationError(`Query filter is not allowed: includeInSitemap.${operator}`);
    }
    return value
      ? "exists (select 1 from cms_pages page left join cms_seo_pages seo on seo.page_id=page.id where page.id=entry.page_id and coalesce(seo.include_in_sitemap, 1)=1)"
      : "not exists (select 1 from cms_pages page left join cms_seo_pages seo on seo.page_id=page.id where page.id=entry.page_id and coalesce(seo.include_in_sitemap, 1)=1)";
  }
  throw new CmsValidationError(`Query filter is not allowed: ${field}.${operator}`);
}

