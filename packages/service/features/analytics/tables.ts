import { serpTables } from "./serp/tables.ts";
import { searchTables } from "./search-tables.ts";
import { schema } from "@platform/database/schema.ts";

export const analyticsTables = [
  ...searchTables,
  ...serpTables,
  schema.define("analytics_settings", (t) => [
    t.string("id", 16).ascii().primary(),
    t.string("consent", 16).ascii(),
    t.string("timezone", 64).ascii().default("UTC"),
    t.integer("revision").default(1),
    t.string("created_at", 64),
    t.string("updated_at", 64),
    t.check("analytics_settings_consent_check", "consent in ('required','exempt')"),
    t.check("analytics_settings_id_check", "id = 'default'"),
  ]),
  schema.define("analytics_rollups", (t) => [
    t.string("id", 36).ascii().primary(),
    t.string("grain", 8).ascii(),
    t.string("period_start", 10).ascii(),
    t.string("timezone", 64).ascii(),
    t.string("dimension_type", 16).ascii(),
    t.string("dimension_key", 500),
    t.integer("pageviews").default(0),
    t.integer("sessions").default(0),
    t.integer("engaged_sessions").default(0),
    t.integer("new_visitors").default(0),
    t.integer("engagement_ms").default(0),
    t.integer("unique_users").default(0),
    t.integer("users_available").default(0),
    t.integer("sampled").default(0),
    t.integer("final").default(0),
    t.integer("totals_applied").default(0),
    t.string("created_at", 64),
    t.string("updated_at", 64),
    t.unique(
      ["grain", "period_start", "timezone", "dimension_type", "dimension_key"],
      "analytics_rollups_identity_idx",
    ),
    t.index(["grain", "period_start"], "analytics_rollups_period_idx"),
    t.index(["dimension_type"], "analytics_rollups_dimension_idx"),
    t.check("analytics_rollups_grain_check", "grain in ('day','month','total')"),
    t.check(
      "analytics_rollups_dimension_check",
      "dimension_type in ('site','page','entry','channel','country','device','browser','domain','locale','source','referrer','os','region','campaign','landing')",
    ),
    t.check(
      "analytics_rollups_flags_check",
      "users_available in (0,1) and sampled in (0,1) and final in (0,1) and totals_applied in (0,1)",
    ),
  ]),
];
