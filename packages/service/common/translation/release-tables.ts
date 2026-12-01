import { schema } from "@platform/database/schema.ts";

export const translationReleaseTables = [
  schema.define("translation_releases", t => [
    t.string("locale", 32).ascii().binary(),
    t.string("generation", 44).ascii().binary(),
    t.integer("sequence"),
    t.text("created_at"),
    t.primary("locale", "generation"),
    t.unique(["locale", "sequence"], "translation_releases_sequence_idx"),
  ]),
  schema.define("translation_release_records", t => [
    t.string("locale", 32).ascii().binary(),
    t.string("key", 628).binary(),
    t.integer("sequence"),
    t.text("value_json").nullable(),
    t.integer("revision").nullable(),
    t.string("source_checksum", 64).ascii().binary().nullable(),
    t.integer("source_version").nullable(),
    t.string("origin", 16).ascii().binary().nullable(),
    t.text("created_at").nullable(),
    t.text("updated_at").nullable(),
    t.primary("locale", "key", "sequence"),
  ]),
] as const;

export const translationPublicationLocaleTable = schema.define("translation_publication_locales", t => [
  t.string("locale", 32).ascii().binary(),
  t.primary("locale"),
]);
