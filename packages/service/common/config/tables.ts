import { schema } from "@platform/database/schema.ts";

export const configTables = [
  schema.define("config_records", (t) => [
    t.string("id", 36).primary(),
    t.string("key", 240),
    t.text("value_raw"),
    t.text("encoding"),
    t.text("visibility").default("private"),
    t.integer("version"),
    t.text("created_at"),
    t.text("created_by").nullable(),
    t.text("updated_at"),
    t.text("updated_by").nullable(),
    t.string("deleted_at", 64).nullable(),
    t.text("deleted_by").nullable(),
    t.unique(["key"], "config_records_key_idx"),
    t.index(["deleted_at", "key"], "config_records_deleted_at_key_idx"),
    t.check("config_records_key_length_check", "length(key) between 1 and 240"),
    t.check("config_records_visibility_check", "visibility in ('private', 'public')"),
  ]),
] as const;
