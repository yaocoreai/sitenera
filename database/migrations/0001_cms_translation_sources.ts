import { schema } from "@platform/database/schema.ts";

export default [
  schema.create("cms_translation_sources", t => {
    t.string("key", 240).ascii().binary().primary();
    t.string("token", 36);
    t.integer("content_revision");
    t.string("layout_id", 36).ascii().nullable();
    t.string("template_id", 36).ascii().nullable();
    t.string("page_id", 36).ascii().nullable();
    t.string("asset_id", 36).ascii().nullable();
    t.text("source_json").nullable();
    t.string("copy_key", 240).nullable();
    t.string("state", 16);
    t.string("attempted_at", 64).default("");
    t.string("source_checksum", 64).nullable();
    t.index(["state", "attempted_at", "key"], "cms_translation_sources_pending_idx");
    t.index(["layout_id"], "cms_translation_sources_layout_idx");
    t.index(["template_id"], "cms_translation_sources_template_idx");
    t.index(["page_id"], "cms_translation_sources_page_idx");
    t.index(["asset_id"], "cms_translation_sources_asset_idx");
    t.foreign(["layout_id"], "cms_translation_sources_layout_fk", "cms_themes", ["id"], "cascade");
    t.foreign(["template_id"], "cms_translation_sources_template_fk", "cms_theme_templates", ["id"], "cascade");
    t.foreign(["page_id"], "cms_translation_sources_page_fk", "cms_pages", ["id"], "cascade");
    t.foreign(["asset_id"], "cms_translation_sources_asset_fk", "cms_asset_resource_extensions", ["id"], "cascade");
  }),
];
