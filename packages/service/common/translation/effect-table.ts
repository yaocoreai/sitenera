import { schema } from "@platform/database/schema.ts";

export const translationEffectTable = schema.define("translation_effects", (t) => [
  t.string("key", 628).binary(),
  t.string("locale", 32).binary(),
  t.integer("revision"),
  t.integer("removed"),
  t.integer("notify_records").default(0),
  t.string("updated_at", 64).ascii(),
  t.string("claimed_until", 64).ascii().nullable(),
  t.string("claim_id", 36).ascii().nullable(),
  t.primary("key", "locale"),
  t.index(["updated_at", "key", "locale"], "translation_effects_updated_idx"),
  t.index(["claimed_until", "updated_at"], "translation_effects_claimed_idx"),
  t.check("translation_effects_removed_check", "removed in (0, 1)"),
  t.check("translation_effects_notify_records_check", "notify_records in (0, 1)"),
  t.check("translation_effects_revision_check", "revision >= 1"),
]);
