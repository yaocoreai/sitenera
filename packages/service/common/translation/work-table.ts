import { schema } from "@platform/database/schema.ts";
import { translationWorkStateExpression } from "./state.ts";

export const translationWorkTable = schema.define("translation_work", (t) => [
  t.string("key", 628).binary(),
  t.string("locale", 32).binary(),
  t.string("group_key", 64).binary(),
  t.integer("source_version"),
  t.string("attempt_id", 36),
  t.string("state", 16),
  t.integer("attempt_count"),
  t.string("next_attempt_at", 32).ascii(),
  t.string("lease_until", 32).ascii().nullable(),
  t.string("last_error", 1000).nullable(),
  t.text("updated_at"),
  t.primary("key", "locale"),
  t.index(["next_attempt_at", "key", "locale"], "translation_work_next_attempt_at_idx"),
  t.index(["group_key", "locale", "state"], "translation_work_group_locale_idx"),
  t.index(["state", "lease_until"], "translation_work_state_lease_idx"),
  t.check("translation_work_state_check", translationWorkStateExpression),
  t.check("translation_work_version_check", "source_version >= 1 and attempt_count >= 1"),
]);
