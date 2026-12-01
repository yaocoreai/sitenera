import { entryListOrderTable, entryListTable } from "./entry/list-table.ts";
import { seoAuditTables, seoAuditMetadataTables, seoAuditRecheckTables } from "./seo-audit/tables.ts";
import { cmsModuleKindFixedVisibility, cmsModuleKinds } from "@service/features/cms/contract/module-kind.ts";
import { cmsRecordStatuses } from "@service/features/cms/contract/record-status.ts";
import { cmsRedirectStatusCodes } from "@service/features/cms/contract/redirect-status.ts";
import { translationWorkStateExpression } from "../../common/translation/service.ts";
import { cmsVisibilities } from "@service/features/cms/contract/visibility.ts";
import { schema } from "@platform/database/schema.ts";

function quotedSqlList(values: readonly string[]) {
  return [...values]
    .sort()
    .map((value) => `'${value}'`)
    .join(",");
}

function sqlIn(column: string, values: readonly string[]) {
  return `${column} in (${values.map((value) => `'${value}'`).join(",")})`;
}

function sqlInNumbers(column: string, values: readonly number[]) {
  return `${column} in (${values.join(", ")})`;
}

function moduleKindCheckExpression() {
  return `type in (${quotedSqlList(cmsModuleKinds)})`;
}

const recordStatusCheck = sqlIn("status", cmsRecordStatuses);
const visibilityCheck = sqlIn("visibility", cmsVisibilities);

function moduleVisibilityCheckExpression() {
  const fixed = cmsModuleKinds
    .flatMap((kind) => {
      const visibility = cmsModuleKindFixedVisibility(kind);
      return visibility ? [`(type <> '${kind}' or visibility = '${visibility}')`] : [];
    })
    .sort();
  return `${visibilityCheck}${fixed.length ? ` and ${fixed.join(" and ")}` : ""}`;
}

export const cmsIndexReferencesTable = schema.define("cms_index_references", (t) => [
  t.string("owner_type", 32).ascii(),
  t.string("owner_id", 128).ascii(),
  t.string("field_key", 128).ascii(),
  t.string("locale", 32).ascii(),
  t.string("path", 2048).ascii(),
  t.string("resource_type", 64).ascii(),
  t.string("resource_id", 128).ascii(),
  t.string("reference_key", 512).ascii().nullable(),
  t.primary("owner_type", "owner_id", "field_key", "locale", "path", "resource_type", "resource_id"),
  t.index(["resource_type", "resource_id"], "cms_index_references_target_idx"),
  t.index(["resource_type", "resource_id", "owner_type", "field_key", "locale", "owner_id"], "cms_index_references_category_idx"),
]);

export const cmsTables = [
  ...seoAuditTables,
  ...seoAuditMetadataTables,
  ...seoAuditRecheckTables,
  schema.define("cms_route_redirects", (t) => [
    t.string("id", 36).ascii().primary(),
    t.string("host", 255).ascii().nullable(),
    t.string("from_path", 686),
    t.string("to_path", 2048),
    t.integer("status_code").default(302),
    t.string("remark", 500).nullable(),
    t.string("status", 16).ascii(),
    t.integer("revision").default(1),
    t.string("created_at", 64),
    t.string("updated_at", 64),
    t.unique(["from_path"], "cms_route_redirects_global_path_idx", "host is null"),
    t.unique(["host", "from_path"], "cms_route_redirects_host_path_idx", "host is not null"),
    t.index(["host"], "cms_route_redirects_host_idx"),
    t.index(["status"], "cms_route_redirects_status_idx"),
    t.index(["from_path"], "cms_route_redirects_from_path_idx"),
    t.check("cms_route_redirects_status_check", recordStatusCheck),
    t.check("cms_route_redirects_status_code_check", sqlInNumbers("status_code", cmsRedirectStatusCodes)),
  ]),
  schema.define("cms_files", (t) => [
    t.string("id", 36).ascii().primary(),
    t.string("domain_id", 36).ascii().nullable(),
    t.string("path", 512),
    t.text("content_json"),
    t.string("content_type", 255).ascii().nullable(),
    t.string("status", 16).ascii(),
    t.integer("revision").default(1),
    t.string("created_at", 64),
    t.string("updated_at", 64),
    t.unique(["path"], "cms_files_global_path_idx", "domain_id is null"),
    t.unique(["domain_id", "path"], "cms_files_domain_path_idx", "domain_id is not null"),
    t.index(["domain_id"], "cms_files_domain_id_idx"),
    t.index(["status", "path"], "cms_files_status_path_idx"),
    t.index(["path", "id"], "cms_files_path_idx"),
    t.check("cms_files_status_check", recordStatusCheck),
  ]),
  schema.define("cms_modules", (t) => [
    t.string("id", 36).ascii().primary(),
    t.string("parent_key", 128).ascii().nullable(),
    t.string("key", 128).ascii(),
    t.string("name", 128),
    t.string("group_key", 64).ascii(),
    t.string("type", 16).ascii(),
    t.string("visibility", 16).ascii().default("public"),
    t.string("route_prefix", 255),
    t.string("default_template_key", 128).ascii().nullable(),
    t.text("fixed_schema_json").default("{}"),
    t.integer("entry_epoch").default(0),
    t.integer("translation_generation").default(0),
    t.integer("translation_applied").default(0),
    t.text("translation_attempted_at").nullable(),
    t.text("properties_json").default("{}"),
    t.integer("sort_order").default(0),
    t.string("status", 16).ascii(),
    t.integer("revision").default(1),
    t.string("created_at", 64),
    t.string("updated_at", 64),
    t.unique(["key"], "cms_modules_key_idx"),
    t.index(["parent_key", "status"], "cms_modules_parent_status_idx"),
    t.index(["sort_order", "key"], "cms_modules_sort_order_idx"),
    t.index(["group_key"], "cms_modules_group_key_idx"),
    t.check("cms_modules_type_check", moduleKindCheckExpression()),
    t.check("cms_modules_visibility_check", moduleVisibilityCheckExpression()),
    t.foreign(["parent_key"], "cms_modules_parent_fk", "cms_modules", ["key"]),
  ]),
  schema.define("cms_index_search", (t) => [
    t.string("owner_id", 36).ascii(),
    t.string("locale", 32).ascii(),
    t.string("field_key", 128).ascii(),
    t.integer("position"),
    t.text("search_text"),
    t.primary("owner_id", "locale", "field_key", "position"),
    t.index(["locale", "owner_id", "field_key"], "cms_index_search_locale_idx"),
  ]),
  cmsIndexReferencesTable,
  schema.define("cms_pages", (t) => [
    t.string("id", 36).ascii().primary(),
    t.string("module_id", 36).ascii(),
    t.string("route_prefix", 255),
    t.string("route_key", 255),
    t.string("route_path", 512),
    t.string("template_key", 128).ascii(),
    t.text("content_json").default("{}"),
    t.string("status", 16).ascii(),
    t.string("remark", 500).nullable(),
    t.string("created_at", 64),
    t.string("updated_at", 64),
    t.unique(["route_path"], "cms_pages_route_path_idx"),
    t.index(["module_id", "status", "route_path"], "cms_pages_module_idx"),
    t.index(["template_key"], "cms_pages_template_key_idx"),
    t.check("cms_pages_status_check", recordStatusCheck),
    t.foreign(["module_id"], "cms_pages_module_fk", "cms_modules", ["id"]),
  ]),
  schema.define("cms_seo_modules", (t) => [
    t.string("module_id", 36).ascii().primary(),
    t.integer("include_in_sitemap"),
    t.text("content_json").nullable(),
    t.integer("product_snippet_check").default(1),
    t.check("cms_seo_modules_sitemap_check", "include_in_sitemap in (0, 1)"),
    t.foreign(["module_id"], "cms_seo_modules_module_fk", "cms_modules", ["id"], "cascade"),
  ]),
  schema.define("cms_seo_pages", (t) => [
    t.string("page_id", 36).ascii().primary(),
    t.integer("include_in_sitemap"),
    t.integer("noindex").default(0),
    t.text("content_json").nullable(),
    t.check("cms_seo_pages_sitemap_check", "include_in_sitemap in (0, 1)"),
    t.check("cms_seo_pages_noindex_check", "noindex in (0, 1)"),
    t.foreign(["page_id"], "cms_seo_pages_page_fk", "cms_pages", ["id"], "cascade"),
  ]),
  schema.define("cms_seo_locales", (t) => [
    t.string("page_id", 36).ascii(),
    t.string("locale", 35).ascii(),
    t.string("title", 512).nullable(),
    t.string("description", 2000).nullable(),
    t.string("keywords", 500).nullable(),
    t.text("image_json").nullable(),
    t.integer("noindex").default(0),
    t.primary("page_id", "locale"),
    t.index(["locale"], "cms_seo_locales_locale_idx"),
    t.check("cms_seo_locales_locale_check", "length(locale) between 1 and 35"),
    t.check("cms_seo_locales_title_check", "title is null or length(title) between 1 and 512"),
    t.check(
      "cms_seo_locales_description_check",
      "description is null or length(description) between 1 and 2000",
    ),
    t.check("cms_seo_locales_keywords_check", "keywords is null or length(keywords) between 1 and 500"),
    t.check("cms_seo_locales_noindex_check", "noindex in (0, 1)"),
    t.foreign(["page_id"], "cms_seo_locales_page_fk", "cms_pages", ["id"], "cascade"),
  ]),
  schema.define("cms_page_locales", (t) => [
    t.string("page_id", 36).ascii(),
    t.string("locale", 35).ascii(),
    t.text("content_json"),
    t.integer("revision").default(1),
    t.integer("published").default(1),
    t.primary("page_id", "locale"),
    t.index(["locale"], "cms_page_locales_locale_idx"),
    t.check("cms_page_locales_locale_check", "length(locale) between 1 and 35"),
    t.check("cms_page_locales_revision_check", "revision >= 1"),
    t.foreign(["page_id"], "cms_page_locales_page_fk", "cms_pages", ["id"], "cascade"),
  ]),
  schema.define("cms_seo_locale_work", (t) => [
    t.string("page_id", 36).ascii(),
    t.string("locale", 35).ascii(),
    t.string("attempt_id", 36).ascii(),
    t.string("state", 16).ascii(),
    t.integer("attempt_count"),
    t.string("next_attempt_at", 32).ascii(),
    t.text("lease_until").nullable(),
    t.string("last_error", 1000).nullable(),
    t.text("updated_at"),
    t.primary("page_id", "locale"),
    t.index(["next_attempt_at", "page_id", "locale"], "cms_seo_locale_work_next_attempt_at_idx"),
    t.index(["locale", "state"], "cms_seo_locale_work_locale_idx"),
    t.check("cms_seo_locale_work_state_check", translationWorkStateExpression),
    t.check("cms_seo_locale_work_attempt_check", "attempt_count >= 1"),
    t.check("cms_seo_locale_work_locale_check", "length(locale) between 1 and 35"),
    t.foreign(["page_id"], "cms_seo_locale_work_page_fk", "cms_pages", ["id"], "cascade"),
  ]),
  schema.define("cms_seo_locale_removals", (t) => [
    t.string("locale", 35).ascii().primary(),
    t.text("removed_at"),
    t.check("cms_seo_locale_removals_locale_check", "length(locale) between 1 and 35"),
  ]),
  schema.define("cms_asset_sources", (t) => [
    t.string("id", 36).ascii().primary(),
    t.string("key", 64).ascii(),
    t.string("label", 128),
    t.string("provider_key", 64).ascii(),
    t.string("resource_driver_key", 64).ascii(),
    t.string("directory_driver_key", 64).ascii(),
    t.string("connection_key", 128).ascii().nullable(),
    t.text("config_json"),
    t.integer("sort_order").default(0),
    t.string("status", 16).ascii(),
    t.integer("revision").default(1),
    t.string("created_at", 64),
    t.string("updated_at", 64),
    t.unique(["key"], "cms_asset_sources_key_idx"),
    t.index(["status", "sort_order", "key"], "cms_asset_sources_status_order_idx"),
    t.check("cms_asset_sources_status_check", recordStatusCheck),
  ]),
  schema.define("cms_asset_directories", (t) => [
    t.string("id", 36).ascii().primary(),
    t.string("source_id", 36).ascii(),
    t.string("parent_id", 36).ascii().nullable(),
    t.string("name", 255),
    t.string("parent_key", 36).ascii(),
    t.string("name_normalized", 255),
    t.integer("sort_order").default(0),
    t.integer("revision").default(1),
    t.string("created_at", 64),
    t.string("updated_at", 64),
    t.index(["parent_id"], "cms_asset_directories_parent_id_idx"),
    t.index(["source_id", "parent_id", "sort_order"], "cms_asset_directories_source_parent_idx"),
    t.index(["source_id", "sort_order", "name"], "cms_asset_directories_source_order_idx"),
    t.unique(["source_id", "parent_key", "name_normalized"], "cms_asset_directories_source_parent_name_idx"),
    t.foreign(["source_id"], "cms_asset_directories_source_fk", "cms_asset_sources", ["id"]),
    t.foreign(["parent_id"], "cms_asset_directories_parent_fk", "cms_asset_directories", ["id"]),
  ]),
  schema.define("cms_asset_resource_extensions", (t) => [
    t.string("id", 36).ascii().primary(),
    t.string("source_id", 36).ascii(),
    t.text("resource_id"),
    t.text("title").nullable(),
    t.text("alt").nullable(),
    t.string("remark", 500).nullable(),
    t.string("asset_type", 16).ascii(),
    t.string("content_type", 255).ascii().nullable(),
    t.integer("width").nullable(),
    t.integer("height").nullable(),
    t.integer("duration_seconds").nullable(),
    t.string("published_at", 64).nullable(),
    t.string("poster_extension_id", 36).ascii().nullable(),
    t.string("status", 16).ascii(),
    t.integer("revision").default(1),
    t.string("created_at", 64),
    t.string("updated_at", 64),
    t.index(["source_id", "status", "asset_type"], "cms_asset_resource_extensions_source_idx"),
    t.index(["source_id", "created_at", "id"], "cms_asset_resource_extensions_source_created_idx"),
    t.index(["poster_extension_id"], "cms_asset_resource_extensions_poster_idx"),
    t.check("cms_asset_resource_extensions_status_check", recordStatusCheck),
    t.foreign(["source_id"], "cms_asset_resource_extensions_source_fk", "cms_asset_sources", ["id"]),
    t.foreign(
      ["poster_extension_id"],
      "cms_asset_resource_extensions_poster_fk",
      "cms_asset_resource_extensions",
      ["id"],
    ),
  ]),
  schema.define("cms_asset_directory_resources", (t) => [
    t.string("id", 36).ascii().primary(),
    t.string("source_id", 36).ascii(),
    t.string("directory_id", 36).ascii(),
    t.string("extension_id", 36).ascii(),
    t.integer("sort_order").default(0),
    t.string("created_at", 64),
    t.string("updated_at", 64),
    t.unique(["directory_id", "extension_id"], "cms_asset_directory_resources_membership_idx"),
    t.index(["extension_id"], "cms_asset_directory_resources_extension_idx"),
    t.index(
      ["source_id", "directory_id", "sort_order"],
      "cms_asset_directory_resources_source_directory_idx",
    ),
    t.foreign(["source_id"], "cms_asset_directory_resources_source_fk", "cms_asset_sources", ["id"]),
    t.foreign(["directory_id"], "cms_asset_directory_resources_directory_fk", "cms_asset_directories", [
      "id",
    ]),
    t.foreign(
      ["extension_id"],
      "cms_asset_directory_resources_extension_fk",
      "cms_asset_resource_extensions",
      ["id"],
    ),
  ]),
  schema.define("cms_themes", (t) => [
    t.string("id", 36).ascii().primary(),
    t.string("name", 128),
    t.text("content_json").default("{}"),
    t.integer("revision").default(1),
    t.string("created_at", 64),
    t.string("updated_at", 64),
  ]),
  schema.define("cms_theme_templates", (t) => [
    t.string("id", 36).ascii().primary(),
    t.string("theme_id", 36).ascii(),
    t.string("key", 128).ascii(),
    t.string("name", 128),
    t.text("content_json").default("{}"),
    t.integer("revision").default(1),
    t.string("created_at", 64),
    t.string("updated_at", 64),
    t.unique(["theme_id", "key"], "cms_theme_templates_theme_key_idx"),
    t.foreign(["theme_id"], "cms_theme_templates_theme_fk", "cms_themes", ["id"]),
  ]),
  entryListTable,
  entryListOrderTable,
] as const;
