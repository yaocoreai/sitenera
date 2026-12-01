import { schema } from "@platform/database/schema.ts";

export const emailTables = [
  schema.define("email_send_usage", (t) => [
    t.string("purpose_key", 64).ascii().primary(),
    t.integer("sends").default(0),
    t.string("created_at", 64).ascii(),
    t.string("updated_at", 64).ascii(),
    t.check("email_send_usage_sends_check", "sends >= 0"),
  ]),
];
