import { schema } from "@platform/database/schema.ts";

export const seoAuditTables = [
  schema.define("cms_seo_audit_runs", (t) => [
    t.string("id", 36).ascii().primary(),
    t.string("started_at", 32),
    t.string("completed_at", 32).nullable(),
    t.string("state", 16),
    t.integer("active_slot").nullable(),
    t.integer("total"),
    t.text("failure").nullable(),
    t.unique(["active_slot"], "cms_seo_audit_runs_active_idx"),
  ]),
  schema.define("cms_seo_audit_pages", (t) => [
    t.string("run_id", 36).ascii(),
    t.integer("ordinal"),
    t.integer("parent_ordinal").nullable(),
    t.text("url"),
    t.string("kind", 16),
    t.text("alternates"),
    t.string("checked_at", 32).nullable(),
    t.text("issues").nullable(),
    t.integer("issue_count").default(0),
    t.integer("status_code").nullable(),
    t.text("title").nullable(),
    t.primary("run_id", "ordinal"),
    t.foreign(["run_id"], "cms_seo_audit_pages_run_fk", "cms_seo_audit_runs", ["id"], "cascade"),
  ]),
];

export const seoAuditMetadataTables = [
  schema.define("cms_seo_audit_metadata", (t) => [
    t.string("run_id", 36).ascii(),
    t.integer("ordinal"),
    t.text("description"),
    t.text("signals"),
    t.primary("run_id", "ordinal"),
    t.foreign(
      ["run_id", "ordinal"],
      "cms_seo_audit_metadata_page_fk",
      "cms_seo_audit_pages",
      ["run_id", "ordinal"],
      "cascade",
    ),
  ]),
];

export const seoAuditRecheckTables = [
  schema.define("cms_seo_audit_rechecks", (t) => [
    t.string("run_id", 36).ascii().primary(),
    t.string("token", 36),
    t.text("ordinals"),
    t.integer("position"),
    t.foreign(["run_id"], "cms_seo_audit_rechecks_run_fk", "cms_seo_audit_runs", ["id"], "cascade"),
  ]),
];
