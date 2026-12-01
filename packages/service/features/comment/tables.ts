import { schema } from "@platform/database/schema.ts";

export const commentThreadTable = schema.define("comment_threads", (t) => [
  t.string("id", 36).ascii().primary(),
  t.string("target_type", 64).ascii(),
  t.string("target_id", 128),
  t.string("visibility", 16).ascii(),
  t.integer("revision").default(1),
  t.string("created_at", 64),
  t.string("updated_at", 64),
  t.unique(["target_type", "target_id"], "comment_threads_target_idx"),
  t.index(["created_at", "id"], "comment_threads_created_idx"),
  t.check("comment_threads_visibility_check", "visibility in ('visible','hidden')"),
]);

export const commentItemTable = schema.define("comment_items", (t) => [
  t.string("id", 36).ascii().primary(),
  t.string("thread_id", 36).ascii(),
  t.string("parent_id", 36).ascii().nullable(),
  t.string("author_kind", 16).ascii(),
  t.string("author_id", 36).ascii().nullable(),
  t.string("author_name", 80),
  t.text("body"),
  t.string("state", 16).ascii(),
  t.string("mark", 16).ascii().default("pending"),
  t.integer("revision").default(1),
  t.string("request_id", 36).ascii(),
  t.string("request_fingerprint", 64).ascii(),
  t.string("edited_at", 64).nullable(),
  t.string("created_at", 64),
  t.string("updated_at", 64),
  t.unique(["thread_id", "id"], "comment_items_thread_id_idx"),
  t.unique(["thread_id", "request_id"], "comment_items_thread_request_idx"),
  t.index(["thread_id", "parent_id", "created_at", "id"], "comment_items_branch_idx"),
  t.index(["thread_id", "state", "created_at"], "comment_items_thread_state_idx"),
  t.index(["author_kind", "author_id"], "comment_items_author_idx"),
  t.index(["mark", "created_at"], "comment_items_mark_created_idx"),
  t.index(["created_at", "id"], "comment_items_created_idx"),
  t.foreign(["thread_id"], "comment_items_thread_fk", "comment_threads", ["id"]),
  t.foreign(["thread_id", "parent_id"], "comment_items_parent_fk", "comment_items", ["thread_id", "id"]),
  t.check("comment_items_author_kind_check", "author_kind in ('anonymous','guest','member','admin')"),
  t.check(
    "comment_items_author_id_check",
    "(author_kind in ('anonymous','admin') and author_id is null) or (author_kind in ('guest','member') and author_id is not null)",
  ),
  t.check("comment_items_state_check", "state in ('visible','hidden','deleted')"),
  t.check("comment_items_mark_check", "mark in ('pending','useful','spam')"),
]);

export const commentTables = [commentThreadTable, commentItemTable];
