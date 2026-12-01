import { schema } from "@platform/database/schema.ts";

import { translationEffectTable } from "./effect-table.ts";
import { translationPublicationLocaleTable, translationReleaseTables } from "./release-tables.ts";
import { translationSourceIntentTable } from "./source-intent-table.ts";
import { translationWorkTable } from "./work-table.ts";

export const translationTables = [
  ...translationReleaseTables,
  translationPublicationLocaleTable,
  translationEffectTable,
  translationWorkTable,
  schema.define("translation_records", (t) => [
    t.string("key", 628).binary(),
    t.string("locale", 32).binary(),
    t.text("value_json"),
    t.integer("revision").default(1),
    t.text("created_at"),
    t.text("updated_at"),
    t.string("source_checksum", 64).ascii().binary().nullable(),
    t.integer("source_version").nullable(),
    t.string("origin", 16).ascii().binary().nullable(),
    t.primary("key", "locale"),
    t.index(["locale", "key"], "translation_records_locale_key_idx"),
    t.check("translation_records_key_length_check", "length(key) between 1 and 628"),
    t.check("translation_records_locale_length_check", "length(locale) between 1 and 32"),
    t.check("translation_records_revision_check", "revision >= 1"),
    t.check(
      "translation_records_source_checksum_check",
      "source_checksum is null or length(source_checksum) = 64",
    ),
    t.check("translation_records_source_version_check", "source_version is null or source_version >= 1"),
    t.check("translation_records_origin_check", "origin is null or origin in ('translated', 'copied')"),
  ]),
  schema.define("translation_sources", (t) => [
    t.string("key", 628).binary(),
    t.string("group_key", 64).binary(),
    t.string("source_locale", 32).binary(),
    t.text("source_json"),
    t.string("checksum", 64).ascii().binary(),
    t.integer("version"),
    t.text("updated_at"),
    t.text("context").nullable(),
    t.primary("key"),
    t.index(["group_key", "key"], "translation_sources_group_key_key_idx"),
    t.check("translation_sources_key_length_check", "length(key) between 1 and 628"),
    t.check("translation_sources_group_key_length_check", "length(group_key) between 1 and 64"),
    t.check("translation_sources_source_locale_length_check", "length(source_locale) between 1 and 32"),
    t.check("translation_sources_checksum_check", "length(checksum) = 64"),
    t.check("translation_sources_version_check", "version >= 1"),
  ]),
  schema.define("translation_groups", (t) => [
    t.string("group_key", 64).binary(),
    t.string("source_locale", 32).binary().nullable(),
    t.text("updated_at"),
    t.integer("declaration_revision").nullable(),
    t.string("clearing_token", 36).ascii().nullable(),
    t.primary("group_key"),
    t.check("translation_groups_group_key_length_check", "length(group_key) between 1 and 64"),
  ]),
  schema.define("translation_group_locales", (t) => [
    t.string("group_key", 64).binary(),
    t.string("locale", 32).binary(),
    t.string("removed_at", 64).nullable(),
    t.primary("group_key", "locale"),
    t.index(["removed_at"], "translation_group_locales_removed_at_idx"),
    t.check("translation_group_locales_group_key_length_check", "length(group_key) between 1 and 64"),
    t.check("translation_group_locales_locale_length_check", "length(locale) between 1 and 32"),
  ]),
  translationSourceIntentTable,
] as const;
