import { schema } from "@platform/database/schema.ts";

export const enumTables = [
  schema.define("enum_catalogs", (t) => [
    t.string("key", 64).primary(),
    t.text("visibility").default("private"),
    t.integer("revision").default(1),
    t.text("updated_at").nullable(),
    t.text("updated_by").nullable(),
    t.check("enum_catalogs_key_check", "length(key) between 1 and 64 and lower(key) = key"),
    t.check("enum_catalogs_visibility_check", "visibility in ('private', 'public')"),
    t.check("enum_catalogs_revision_check", "revision >= 1"),
  ]),
  schema.define("enum_records", (t) => [
    t.string("key", 64),
    t.string("code", 128),
    t.text("label"),
    t.string("parent_key", 64).nullable(),
    t.string("parent_code", 128).nullable(),
    t.string("status", 16).default("active"),
    t.integer("sort_order").default(0),
    t.primary("key", "code"),
    t.foreign(["key"], "enum_records_catalog_fk", "enum_catalogs", ["key"]),
    t.foreign(["parent_key", "parent_code"], "enum_records_parent_fk", "enum_records", ["key", "code"]),
    t.check("enum_records_key_check", "length(key) between 1 and 64 and lower(key) = key"),
    t.check("enum_records_code_check", "length(code) between 1 and 128 and lower(code) = code"),
    t.check("enum_records_label_check", "length(label) between 1 and 255"),
    t.check(
      "enum_records_parent_check",
      "(parent_key is null and parent_code is null) or (parent_key is not null and parent_code is not null)",
    ),
    t.check("enum_records_status_check", "status in ('active', 'inactive')"),
    t.index(["key", "status", "sort_order", "code"], "enum_records_list_idx"),
    t.index(
      ["key", "parent_key", "parent_code", "status", "sort_order", "code"],
      "enum_records_parent_list_idx",
    ),
    t.index(["parent_key", "parent_code"], "enum_records_parent_fk_idx"),
  ]),
] as const;
