import { schema } from "@platform/database/schema.ts";

export const searchTables = [
  schema.define("analytics_search_days", (t) => [
    t.string("scope_id", 36).ascii(),
    t.string("day", 10).ascii(),
    t.string("keyword", 100).binary(),
    t.integer("clicks"),
    t.integer("impressions"),
    t.real("position"),
    t.primary("scope_id", "day", "keyword"),
  ]),
];
