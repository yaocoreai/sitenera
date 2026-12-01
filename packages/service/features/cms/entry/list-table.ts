import { schema } from "@platform/database/schema.ts";

export const entryListOrderTable = schema.define("cms_category_list_orders", (t) => [
  t.string("module_id", 36).ascii(),
  t.string("list_key", 64).ascii(),
  t.string("category_entry_id", 36).ascii(),
  t.string("entry_id", 36).ascii(),
  t.integer("sort_order"),
  t.primary("module_id", "list_key", "category_entry_id", "entry_id"),
  t.index(["module_id", "sort_order"], "cms_category_list_orders_top_idx"),
  t.index(["entry_id"], "cms_category_list_orders_entry_idx"),
  t.index(["category_entry_id"], "cms_category_list_orders_category_idx"),
  t.foreign(["module_id"], "cms_category_list_orders_module_fk", "cms_modules", ["id"], "cascade"),
]);

export const entryListTable = schema.define("cms_list_publications", (t) => [
  t.string("module_id", 36).ascii(),
  t.string("scope_key", 42).ascii(),
  t.string("generation", 36).ascii(),
  t.integer("pending"),
  t.primary("module_id", "scope_key"),
  t.index(["pending", "module_id"], "cms_list_publications_pending_idx"),
  t.foreign(["module_id"], "cms_list_publications_module_fk", "cms_modules", ["id"], "cascade"),
]);
