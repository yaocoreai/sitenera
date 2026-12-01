import { schema } from "@platform/database/schema.ts";

export const aiTables = [
  schema.define("ai_agent_usage", (t) => [
    t.string("agent_key", 512).ascii().primary(),
    t.integer("calls").default(0),
    t.integer("input_tokens").default(0),
    t.integer("output_tokens").default(0),
    t.integer("total_tokens").default(0),
    t.string("created_at", 64).ascii(),
    t.string("updated_at", 64).ascii(),
    t.check(
      "ai_agent_usage_counts_check",
      "calls >= 0 and input_tokens >= 0 and output_tokens >= 0 and total_tokens >= 0",
    ),
  ]),
];
