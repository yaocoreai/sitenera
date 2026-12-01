import { schema } from "@platform/database/schema.ts";

export const serpTables = [schema.define("analytics_serp_samples", t => [
  t.string("id", 64).ascii().primary(), t.string("day", 10), t.string("engine", 10),
  t.string("channel_id", 64).nullable(), t.string("keyword", 100).binary(), t.string("provider", 20), t.string("domain", 253),
  t.string("country", 2), t.string("language", 8), t.integer("revision"), t.text("status"), t.string("job_id", 255),
  t.integer("position").nullable(), t.text("url").nullable(), t.integer("result_count").nullable(),
  t.text("checked_at").nullable(), t.text("snapshot_key").nullable(), t.text("error").nullable(),
  t.index(["channel_id", "engine"], "analytics_serp_samples_channel_idx"),
  t.index(["day", "engine"], "analytics_serp_samples_day_idx"),
])];
