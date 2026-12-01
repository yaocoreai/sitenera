import { schema } from "@platform/database/schema.ts";

export const translationSourceIntentTable = schema.define("translation_source_intents", t => [
  t.string("key", 628).binary().primary(),
  t.string("group_key", 64).binary(),
  t.string("token", 36),
  t.integer("content_revision"),
  t.string("owner_type", 64).nullable(),
  t.string("owner_id", 240).nullable(),
  t.text("source_json").nullable(),
  t.string("copy_key", 628).binary().nullable(),
  t.string("state", 16),
  t.string("attempted_at", 64).default(""),
  t.string("source_checksum", 64).nullable(),
  t.index(["group_key", "state", "attempted_at"], "translation_source_intents_pending_idx"),
]);
