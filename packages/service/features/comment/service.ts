import { orm } from "@platform/database/builder.ts";
import { increment } from "@platform/database/expression.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { Config } from "../../common/config/contracts.ts";
import type { Cache } from "@platform/cache/contracts.ts";
import { isDatabaseConstraintError } from "../../common/database/error.ts";
import {
  CommentConflictError,
  CommentConfigError,
  CommentForbiddenError,
  CommentUnavailableError,
  CommentValidationError,
} from "./errors.ts";
import { consumeCommentQuota } from "./quota.ts";
import {
  assertPolicyWrite,
  commentSettingsKey,
  commentThreadPolicyKey,
  commentTypePolicyKey,
  commentMarks,
  parseSettings,
  readCommentLayers,
  type CommentAuthorKind,
  type CommentMark,
  type CommentPolicy,
} from "./settings.ts";
import { commentTargetReader } from "./targets.ts";

const bodyLimit = 5_000;
const pageLimit = 100;
const unavailable = "Comment thread is unavailable";

export type CommentActor = Readonly<{
  kind: CommentAuthorKind;
  accountId: string | null;
  name: string | null;
}>;

export type CommentDeps = Readonly<{
  database: Database;
  config: Config;
  cache: Cache;
  consumeTicket?(ticket: string): Promise<void>;
  source?: string;
}>;

type ThreadRow = Readonly<{
  id: string;
  target_type: string;
  target_id: string;
  visibility: string;
  revision: number;
  created_at: string;
  updated_at: string;
}>;

type ItemRow = Readonly<{
  id: string;
  thread_id: string;
  parent_id: string | null;
  author_kind: string;
  author_id: string | null;
  author_name: string;
  body: string;
  state: string;
  mark: string;
  revision: number;
  request_id: string;
  request_fingerprint: string;
  edited_at: string | null;
  created_at: string;
  updated_at: string;
}>;

export async function createCommentThread(deps: CommentDeps, targetType: string, targetId: string) {
  const reader = commentTargetReader(targetType);
  const target = await reader.readAdmin(deps.database, deps.config, targetId);
  if (target.reason === "missing" || target.reason === "unsupported") {
    throw new CommentValidationError("Comment target was not found");
  }
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  try {
    const db = orm(deps.database);
    await db
      .table("comment_threads")
      .insert({
        id,
        target_type: targetType,
        target_id: targetId,
        visibility: "visible",
        revision: 1,
        created_at: now,
        updated_at: now,
      })
      .run();
  } catch (error) {
    if (isDatabaseConstraintError(error, "unique")) throw new CommentConflictError("Comment thread already exists");
    throw error;
  }
  return readAdminThread(deps, id);
}

export async function updateCommentThread(deps: CommentDeps, threadId: string, visibility: "visible" | "hidden", expectedRevision: number) {
  const now = new Date().toISOString();
  const db = orm(deps.database);
  const result = await db
    .table("comment_threads")
    .where("id", threadId)
    .where("revision", expectedRevision)
    .update({ visibility, revision: increment("revision", 1), updated_at: now })
    .run();
  if (!result.rowsWritten) throw new CommentConflictError("Comment thread revision conflict");
  return readAdminThread(deps, threadId);
}

export async function readPublicCommentThread(deps: CommentDeps, targetType: string, targetId: string, actor?: CommentActor) {
  await requirePublicTarget(deps, targetType, targetId);
  let thread = await findThreadByTarget(deps.database, targetType, targetId);
  const layers = await readCommentLayers(deps.config, targetType, thread?.id);
  if (!thread && layers.policy.enabled) thread = await openCommentThread(deps, targetType, targetId);
  const visible = thread?.visibility === "visible" ? thread : undefined;
  return {
    available: true as const,
    thread: visible ? { id: visible.id, targetType: visible.target_type, targetId: visible.target_id } : null,
    policy: publicPolicy(layers.policy, actor),
  };
}

export async function listPublicComments(
  deps: CommentDeps,
  input: Readonly<{ threadId: string; parentId: string | null; cursor?: string; limit: number; actor?: CommentActor }>,
) {
  const thread = await requireVisibleThread(deps, input.threadId);
  await requireParent(deps.database, thread.id, input.parentId);
  const rows = await listBranch(deps.database, thread.id, input.parentId, input.cursor, input.limit);
  const page = rows.slice(0, input.limit);
  const replies = await replyIds(deps.database, thread.id, page.map((row) => row.id));
  const layers = await readCommentLayers(deps.config, thread.target_type, thread.id);
  return {
    items: page.map((row) => projectItem(row, replies.has(row.id), layers.policy, input.actor)),
    nextCursor: rows.length > input.limit ? encodeCursor(page.at(-1)!) : null,
  };
}

export async function listAdminComments(
  deps: CommentDeps,
  input: Readonly<{
    threadId?: string;
    targetType?: string;
    targetId?: string;
    authorKind?: string;
    state?: string;
    mark?: string;
    parentId?: string;
    rootId?: string;
    roots?: boolean;
    page: number;
    pageSize: number;
  }>,
) {
  const where: string[] = [];
  const values: unknown[] = [];
  const branchValues: unknown[] = [];
  let branch = "";
  if (input.rootId) {
    branch = `recursive branch(id) as (
      select id from comment_items where parent_id=? and thread_id=(select thread_id from comment_items where id=?)
      union all
      select child.id from comment_items child join branch on child.parent_id=branch.id
    ) `;
    branchValues.push(input.rootId, input.rootId);
    where.push("item.id in (select id from branch)");
  } else if (input.roots) where.push("item.parent_id is null");
  else if (input.parentId) {
    where.push("item.parent_id=?");
    values.push(input.parentId);
  }
  if (input.threadId) {
    where.push("item.thread_id=?");
    values.push(input.threadId);
  }
  if (input.targetType) {
    where.push("thread.target_type=?");
    values.push(input.targetType);
  }
  if (input.targetId) {
    where.push("thread.target_id=?");
    values.push(input.targetId);
  }
  if (input.authorKind) {
    where.push("item.author_kind=?");
    values.push(input.authorKind);
  }
  if (input.state) {
    where.push("item.state=?");
    values.push(input.state);
  }
  const scopeClause = where.join(" and ");
  const scopeValues = [...values];
  if (input.mark) {
    where.push("item.mark=?");
    values.push(input.mark);
  }
  const db = orm(deps.database);
  const table = db.table("comment_items").as("item");
  const base = (columns: string) => table.selectRaw(columns).withRaw(branch, ...branchValues)
    .joinRaw("join comment_threads thread on thread.id=item.thread_id");
  const rows = await base("item.*, thread.target_type, thread.target_id, thread.visibility as thread_visibility, thread.revision as thread_revision, parent.author_name as reply_to_name, (select count(*) from comment_items reply where reply.parent_id=item.id) as reply_count")
    .joinRaw("left join comment_items parent on parent.id=item.parent_id").whereRaw(where.join(" and "), ...values)
    .orderByRaw("item.created_at desc, item.id desc").limitRaw("?", input.pageSize).offsetRaw("?", (input.page-1)*input.pageSize).getResult<AdminListRow>();
  const count = await base("count(*) as count").whereRaw(where.join(" and "), ...values).first<{count:number}>();
  const marked = await base("item.mark as mark, count(*) as count").whereRaw(scopeClause,...scopeValues)
    .groupByRaw("item.mark").getResult<{mark:string;count:number}>();
  const targets = new Map<string, Awaited<ReturnType<ReturnType<typeof commentTargetReader>["readAdmin"]>>>();
  const items = [];
  for (const row of rows.results) {
    const key = `${row.target_type}\n${row.target_id}`;
    let target = targets.get(key);
    if (!target) {
      target = await commentTargetReader(row.target_type).readAdmin(deps.database, deps.config, row.target_id);
      targets.set(key, target);
    }
    items.push(adminItem(row, {
      targetType: row.target_type,
      targetId: row.target_id,
      target,
      threadVisibility: row.thread_visibility === "hidden" ? "hidden" : "visible",
      threadRevision: Number(row.thread_revision),
      replyToName: row.parent_id ? (row.reply_to_name ?? "") : null,
      replyCount: Number(row.reply_count ?? 0),
    }));
  }
  return {
    items,
    page: input.page,
    pageSize: input.pageSize,
    total: Number(count?.count ?? 0),
    marks: commentMarkCounts(marked.results ?? []),
  };
}

export async function createComment(
  deps: CommentDeps,
  input: Readonly<{ actor: CommentActor; threadId: string; parentId: string | null; body: string; requestId: string; ticket?: string }>,
) {
  const body = cleanBody(input.body);
  const thread = await requireVisibleThread(deps, input.threadId);
  const parent = await requireParent(deps.database, thread.id, input.parentId);
  const layers = await readCommentLayers(deps.config, thread.target_type, thread.id);
  assertCanCreate(layers.policy, input.actor, input.parentId !== null);
  const digest = await requestFingerprint(input.actor, input.parentId, body);
  const db = orm(deps.database);
  const existing = await db
    .table("comment_items")
    .where("thread_id", thread.id)
    .where("request_id", input.requestId)
    .first<ItemRow>();
  if (existing) {
    if (existing.request_fingerprint !== digest) throw new CommentConflictError("Comment request conflict");
    return projectStored(deps, existing, layers.policy, input.actor);
  }
  if (input.actor.kind === "anonymous" && (!input.ticket || !deps.consumeTicket)) {
    throw new CommentValidationError("Complete the challenge before commenting");
  }
  await consumeCommentQuota(
    deps.cache,
    layers.quota,
    input.actor.kind === "anonymous"
      ? `${thread.id}:anonymous:${deps.source || "unknown"}`
      : `${thread.id}:${input.actor.kind}:${input.actor.accountId}`,
    input.actor.kind === "anonymous" ? layers.quota.anonymousLimit : layers.quota.accountLimit,
  );
  if (input.actor.kind === "anonymous" && input.ticket) await deps.consumeTicket?.(input.ticket);
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const name = displayName(input.actor);
  try {
    const db = orm(deps.database);
    const result = await db
      .table("comment_items")
      .insertUsing(
        [
          "id",
          "thread_id",
          "parent_id",
          "author_kind",
          "author_id",
          "author_name",
          "body",
          "state",
          "mark",
          "revision",
          "request_id",
          "request_fingerprint",
          "edited_at",
          "created_at",
          "updated_at",
        ],
        "select ?,?,?,?,?,?,?,'visible','pending',1,?,?,null,?,?\n       where exists (select 1 from comment_threads where id=? and visibility='visible' and revision=?)",
        id,
        thread.id,
        input.parentId,
        input.actor.kind,
        input.actor.accountId,
        name,
        body,
        input.requestId,
        digest,
        now,
        now,
        thread.id,
        thread.revision,
      )
      .run();
    if (!result.rowsWritten) throw new CommentConflictError("Comment thread changed");
  } catch (error) {
    if (isDatabaseConstraintError(error, "unique")) {
      const db = orm(deps.database);
      const raced = await db
        .table("comment_items")
        .where("thread_id", thread.id)
        .where("request_id", input.requestId)
        .first<ItemRow>();
      if (raced?.request_fingerprint === digest) return projectStored(deps, raced, layers.policy, input.actor);
      throw new CommentConflictError("Comment request conflict");
    }
    if (isDatabaseConstraintError(error, "foreign_key")) throw new CommentValidationError("Parent comment was not found");
    if (error instanceof CommentConflictError) throw error;
    throw error;
  }
  const saved = await requiredItem(deps.database, id);
  return projectStored(deps, saved, layers.policy, input.actor);
}

export async function createAdminComment(
  deps: CommentDeps,
  input: Readonly<{
    targetType?: string;
    targetId?: string;
    parentId?: string | null;
    authorKind: "anonymous" | "guest" | "member";
    authorId?: string | null;
    authorName?: string | null;
    body: string;
  }>,
) {
  const body = cleanAdminBody(input.body);
  const author = adminAuthor(input);
  const parent = input.parentId ? await requiredItem(deps.database, input.parentId) : null;
  const thread = parent
    ? await requiredStoredThread(deps.database, parent.thread_id)
    : await ensureAdminThread(deps, input.targetType, input.targetId);
  const id = crypto.randomUUID();
  const requestId = crypto.randomUUID();
  const now = new Date().toISOString();
  try {
    const db = orm(deps.database);
    await db
      .table("comment_items")
      .insert({
        id,
        thread_id: thread.id,
        parent_id: parent?.id ?? null,
        author_kind: author.kind,
        author_id: author.authorId,
        author_name: author.authorName,
        body,
        state: "visible",
        mark: "pending",
        revision: 1,
        request_id: requestId,
        request_fingerprint: requestId,
        edited_at: null,
        created_at: now,
        updated_at: now,
      })
      .run();
  } catch (error) {
    if (isDatabaseConstraintError(error, "foreign_key")) throw new CommentValidationError("Parent comment was not found");
    throw error;
  }
  const saved = await requiredItem(deps.database, id);
  const target = await commentTargetReader(thread.target_type).readAdmin(deps.database, deps.config, thread.target_id);
  return adminItem(saved, {
    targetType: thread.target_type,
    targetId: thread.target_id,
    target,
    threadVisibility: thread.visibility === "hidden" ? "hidden" : "visible",
    threadRevision: Number(thread.revision),
    replyToName: parent ? parent.author_name : null,
    replyCount: 0,
  });
}

export async function updateComment(deps: CommentDeps, input: Readonly<{ actor: CommentActor; commentId: string; body: string; expectedRevision: number }>) {
  const body = cleanBody(input.body);
  const current = await requiredItem(deps.database, input.commentId);
  const thread = await requireVisibleThread(deps, current.thread_id);
  const layers = await readCommentLayers(deps.config, thread.target_type, thread.id);
  assertOwner(current, input.actor);
  if (current.state === "deleted") throw new CommentForbiddenError("Deleted comments cannot be edited");
  if (!layers.policy.enabled || !layers.policy.allowAuthorEdit || !layers.policy.allowedAuthors.includes(input.actor.kind)) {
    throw new CommentForbiddenError("Commenting is not allowed");
  }
  const now = new Date().toISOString();
  const db = orm(deps.database);
  const result = await db
    .table("comment_items")
    .where("id", input.commentId)
    .where("revision", input.expectedRevision)
    .where("state", "<>", "deleted")
    .update({ body, revision: increment("revision", 1), edited_at: now, updated_at: now })
    .run();
  if (!result.rowsWritten) throw new CommentConflictError("Comment revision conflict");
  return projectStored(deps, await requiredItem(deps.database, input.commentId), layers.policy, input.actor);
}

export async function deleteComment(deps: CommentDeps, input: Readonly<{ actor: CommentActor; commentId: string; expectedRevision: number }>) {
  const current = await requiredItem(deps.database, input.commentId);
  const thread = await requireVisibleThread(deps, current.thread_id);
  const layers = await readCommentLayers(deps.config, thread.target_type, thread.id);
  assertOwner(current, input.actor);
  if (!layers.policy.allowAuthorDelete) throw new CommentForbiddenError("Commenting is not allowed");
  return clearComment(deps, current, input.expectedRevision, layers.policy, input.actor);
}

export async function markComment(deps: CommentDeps, commentId: string, mark: CommentMark, expectedRevision: number) {
  const current = await requiredItem(deps.database, commentId);
  if (current.state === "deleted") throw new CommentForbiddenError("Deleted comments cannot be marked");
  if (!commentMarks.includes(mark)) throw new CommentValidationError("Invalid comment mark");
  const now = new Date().toISOString();
  const db = orm(deps.database);
  const result = await db
    .table("comment_items")
    .where("id", commentId)
    .where("revision", expectedRevision)
    .where("state", "<>", "deleted")
    .update({ mark, revision: increment("revision", 1), updated_at: now })
    .run();
  if (!result.rowsWritten) throw new CommentConflictError("Comment revision conflict");
  return adminItem(await requiredItem(deps.database, commentId));
}

export async function moderateComment(deps: CommentDeps, commentId: string, state: "visible" | "hidden", expectedRevision: number) {
  const current = await requiredItem(deps.database, commentId);
  if (current.state === "deleted") throw new CommentForbiddenError("Deleted comments cannot be restored");
  const now = new Date().toISOString();
  const db = orm(deps.database);
  const result = await db
    .table("comment_items")
    .where("id", commentId)
    .where("revision", expectedRevision)
    .where("state", "<>", "deleted")
    .update({ state, revision: increment("revision", 1), updated_at: now })
    .run();
  if (!result.rowsWritten) throw new CommentConflictError("Comment revision conflict");
  return adminItem(await requiredItem(deps.database, commentId));
}

export async function deleteCommentByAdmin(deps: CommentDeps, commentId: string, expectedRevision: number) {
  const current = await requiredItem(deps.database, commentId);
  const layers = await readCommentLayers(deps.config, undefined, current.thread_id);
  return adminItem(await clearStored(deps, current, expectedRevision, layers.policy));
}

export async function checkCommentPolicy(config: Config, targetType: string) {
  try {
    const { policy } = await readCommentLayers(config, targetType);
    return policy.enabled ? "enabled" : "disabled";
  } catch (error) {
    if (error instanceof CommentConfigError) return "invalid";
    throw error;
  }
}

export async function readCommentSettingsView(deps: CommentDeps, targetType?: string, threadId?: string) {
  const type = targetType ?? (threadId ? (await findThreadByTargetId(deps.database, threadId))?.target_type : undefined);
  return readCommentLayers(deps.config, type, threadId);
}

async function findThreadByTargetId(database: Database, threadId: string) {
  const db = orm(database);
  return db
    .table("comment_threads")
    .select("target_type")
    .where("id", threadId)
    .first<{ target_type: string }>();
}

export async function writeCommentConfig(
  deps: CommentDeps,
  input: Readonly<{ scope: "global" | "type" | "thread"; targetType?: string; threadId?: string; value: unknown; expectedVersion?: number }>,
) {
  const key = configKey(input.scope, input.targetType, input.threadId);
  const value = input.scope === "global" ? parseSettings(input.value) : assertPolicyWrite(input.value);
  try {
    const plan = await deps.config.prepareSet(key, { value, visibility: "private" }, "admin", input.expectedVersion);
    return await plan.complete(await deps.database.batch(plan.statements));
  } catch (error) {
    throw configFailure(error);
  }
}

export async function deleteCommentConfig(
  deps: CommentDeps,
  input: Readonly<{ scope: "global" | "type" | "thread"; targetType?: string; threadId?: string; expectedVersion?: number }>,
) {
  const key = configKey(input.scope, input.targetType, input.threadId);
  try {
    const plan = await deps.config.prepareDelete(key, "admin", input.expectedVersion);
    return await plan.complete(await deps.database.batch(plan.statements));
  } catch (error) {
    throw configFailure(error);
  }
}

export function normalizePageSize(value: number) {
  if (!Number.isSafeInteger(value) || value < 1 || value > pageLimit) throw new CommentValidationError("Invalid page size");
  return value;
}

async function requirePublicTarget(deps: CommentDeps, targetType: string, targetId: string) {
  const target = await commentTargetReader(targetType).readPublic(deps.database, deps.config, targetId);
  if (!target.available) throw new CommentUnavailableError(unavailable);
  return target;
}

async function requireVisibleThread(deps: CommentDeps, threadId: string) {
  const thread = await requireReadableThread(deps, threadId);
  if (thread.visibility !== "visible") throw new CommentUnavailableError(unavailable);
  return thread;
}

async function requireReadableThread(deps: CommentDeps, threadId: string) {
  const db = orm(deps.database);
  const thread = await db.table("comment_threads").where("id", threadId).first<ThreadRow>();
  if (!thread) throw new CommentUnavailableError(unavailable);
  await requirePublicTarget(deps, thread.target_type, thread.target_id);
  return thread;
}

async function requireParent(database: Database, threadId: string, parentId: string | null) {
  if (!parentId) return null;
  const db = orm(database);
  const parent = await db
    .table("comment_items")
    .select("id", "thread_id")
    .where("id", parentId)
    .first<{ id: string; thread_id: string }>();
  if (!parent || parent.thread_id !== threadId) throw new CommentValidationError("Parent comment was not found");
  return parent;
}

async function findThreadByTarget(database: Database, targetType: string, targetId: string) {
  const db = orm(database);
  return db
    .table("comment_threads")
    .where("target_type", targetType)
    .where("target_id", targetId)
    .first<ThreadRow>();
}

async function requiredStoredThread(database: Database, threadId: string) {
  const db = orm(database);
  const thread = await db.table("comment_threads").where("id", threadId).first<ThreadRow>();
  if (!thread) throw new CommentValidationError("Comment thread was not found");
  return thread;
}

async function ensureAdminThread(deps: CommentDeps, targetType: string | undefined, targetId: string | undefined) {
  const type = targetType?.trim() ?? "";
  const id = targetId?.trim() ?? "";
  if (!type || !id) throw new CommentValidationError("Select a site or module entry");
  const existing = await findThreadByTarget(deps.database, type, id);
  if (existing) return existing;
  const opened = await openCommentThread(deps, type, id);
  if (!opened) throw new CommentValidationError("Comment target was not found");
  return opened;
}

async function openCommentThread(deps: CommentDeps, targetType: string, targetId: string) {
  try {
    await createCommentThread(deps, targetType, targetId);
  } catch (error) {
    if (!(error instanceof CommentConflictError)) throw error;
  }
  return findThreadByTarget(deps.database, targetType, targetId);
}

async function readAdminThread(deps: CommentDeps, threadId: string) {
  const db = orm(deps.database);
  const row = await db.table("comment_threads").where("id", threadId).first<ThreadRow>();
  if (!row) throw new CommentValidationError("Comment thread was not found");
  return adminThread(deps, row);
}

async function adminThread(deps: CommentDeps, row: ThreadRow) {
  const target = await commentTargetReader(row.target_type).readAdmin(deps.database, deps.config, row.target_id);
  const layers = await readCommentLayers(deps.config, row.target_type, row.id);
  return {
    id: row.id,
    targetType: row.target_type,
    targetId: row.target_id,
    visibility: row.visibility,
    revision: Number(row.revision),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    target,
    policy: layers.policy,
    policyVersion: layers.thread?.version ?? null,
  };
}

async function listBranch(database: Database, threadId: string, parentId: string | null, cursor: string | undefined, limit: number) {
  const bound = cursor ? decodeCursor(cursor, threadId, parentId) : undefined;
  const parentClause = parentId ? "parent_id=?" : "parent_id is null";
  const cursorClause = bound ? " and (created_at>? or (created_at=? and id>?))" : "";
  const values: unknown[] = [threadId];
  if (parentId) values.push(parentId);
  if (bound) values.push(bound.createdAt, bound.createdAt, bound.id);
  values.push(limit + 1);
  const db = orm(database);
  const rows = await db
    .table("comment_items")
    .selectRaw("*")
    .whereRaw(`thread_id=? and ${parentClause}${cursorClause}`)
    .orderByRaw("created_at, id")
    .limitRaw("?")
    .statement(...values)
    .all<ItemRow>();
  return rows.results;
}

async function replyIds(database: Database, threadId: string, ids: readonly string[]) {
  if (!ids.length) return new Set<string>();
  const db = orm(database);
  const rows = await db
    .table("comment_items")
    .selectRaw("distinct parent_id as parent_id")
    .whereRaw(`thread_id=? and parent_id in (${ids.map(() => "?").join(",")})`)
    .statement(threadId, ...ids)
    .all<{ parent_id: string }>();
  return new Set(rows.results.map((row) => row.parent_id));
}

function projectItem(row: ItemRow, hasReplies: boolean, policy: CommentPolicy, actor?: CommentActor) {
  const owned = actor ? owns(row, actor) : false;
  const placeholder = row.state !== "visible";
  const actions = owned && row.state !== "deleted"
    ? {
        edit: policy.enabled && policy.allowAuthorEdit && policy.allowedAuthors.includes(actor!.kind),
        delete: policy.allowAuthorDelete,
      }
    : undefined;
  return {
    id: row.id,
    parentId: row.parent_id,
    authorName: placeholder ? "" : row.author_name,
    authorKind: placeholder ? "" : row.author_kind,
    body: placeholder ? "" : row.body,
    placeholder,
    createdAt: row.created_at,
    editedAt: placeholder ? null : row.edited_at,
    revision: Number(row.revision),
    hasReplies,
    ...(actions ? { actions } : {}),
  };
}

async function projectStored(deps: CommentDeps, row: ItemRow, policy: CommentPolicy, actor?: CommentActor) {
  const replies = await replyIds(deps.database, row.thread_id, [row.id]);
  return projectItem(row, replies.has(row.id), policy, actor);
}

type AdminListRow = ItemRow & {
  target_type: string;
  target_id: string;
  thread_visibility: string;
  thread_revision: number;
  reply_to_name: string | null;
  reply_count: number;
};

function adminItem(
  row: ItemRow,
  link?: {
    targetType: string;
    targetId: string;
    target?: { available: boolean; title: string; href: string | null; reason: string | null };
    threadVisibility?: "visible" | "hidden";
    threadRevision?: number;
    replyToName?: string | null;
    replyCount?: number;
  },
) {
  return {
    id: row.id,
    threadId: row.thread_id,
    parentId: row.parent_id,
    authorKind: row.author_kind,
    authorId: row.author_id,
    authorName: row.author_name,
    body: row.body,
    state: row.state,
    mark: readMark(row.mark),
    revision: Number(row.revision),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    editedAt: row.edited_at,
    replyToName: link?.replyToName ?? null,
    replyCount: link?.replyCount ?? 0,
    ...(link ? {
      targetType: link.targetType,
      targetId: link.targetId,
      ...(link.target ? { target: link.target } : {}),
      ...(link.threadVisibility ? { threadVisibility: link.threadVisibility, threadRevision: link.threadRevision ?? 0 } : {}),
    } : {}),
  };
}

function commentMarkCounts(rows: readonly { mark: string; count: number }[]) {
  const marks: Record<CommentMark, number> = { pending: 0, useful: 0, spam: 0 };
  for (const row of rows) {
    const mark = commentMarks.find((item) => item === row.mark);
    const count = Number(row.count);
    if (mark && Number.isFinite(count) && count > 0) marks[mark] += count;
  }
  return marks;
}

function readMark(value: string): CommentMark {
  const mark = commentMarks.find((item) => item === value);
  if (mark) return mark;
  throw new CommentValidationError("Invalid comment mark");
}

async function clearComment(deps: CommentDeps, current: ItemRow, expectedRevision: number, policy: CommentPolicy, actor?: CommentActor) {
  const row = await clearStored(deps, current, expectedRevision, policy);
  return projectStored(deps, row, policy, actor);
}

async function clearStored(deps: CommentDeps, current: ItemRow, expectedRevision: number, _policy: CommentPolicy) {
  if (current.state === "deleted") throw new CommentForbiddenError("Comment text is already deleted");
  const now = new Date().toISOString();
  const db = orm(deps.database);
  const result = await db
    .table("comment_items")
    .where("id", current.id)
    .where("revision", expectedRevision)
    .where("state", "<>", "deleted")
    .update({
      body: "",
      author_name: "",
      state: "deleted",
      revision: increment("revision", 1),
      updated_at: now,
    })
    .run();
  if (!result.rowsWritten) throw new CommentConflictError("Comment revision conflict");
  return requiredItem(deps.database, current.id);
}

function assertCanCreate(policy: CommentPolicy, actor: CommentActor, reply: boolean) {
  if (!policy.enabled || !policy.allowedAuthors.includes(actor.kind)) throw new CommentForbiddenError("Commenting is not allowed");
  if (reply && !policy.allowReplies) throw new CommentForbiddenError("Replies are not allowed");
}

function assertOwner(row: ItemRow, actor: CommentActor) {
  if (row.author_kind === "anonymous" || !owns(row, actor)) throw new CommentForbiddenError("Commenting is not allowed");
}

function owns(row: ItemRow, actor: CommentActor) {
  return row.author_kind === actor.kind && row.author_id !== null && row.author_id === actor.accountId;
}

function publicPolicy(policy: CommentPolicy, actor?: CommentActor) {
  const kind = actor?.kind;
  return {
    enabled: policy.enabled,
    allowReplies: policy.allowReplies,
    allowAuthorEdit: policy.allowAuthorEdit,
    allowAuthorDelete: policy.allowAuthorDelete,
    allowedAuthors: policy.allowedAuthors,
    canCreate: Boolean(policy.enabled && kind && policy.allowedAuthors.includes(kind)),
  };
}

function adminAuthor(input: Readonly<{ authorKind: "anonymous" | "guest" | "member"; authorId?: string | null; authorName?: string | null }>) {
  if (input.authorKind === "anonymous") return { kind: "anonymous" as const, authorId: null, authorName: "Anonymous" };
  const authorId = input.authorId?.trim() ?? "";
  if (!authorId) throw new CommentValidationError(input.authorKind === "guest" ? "Select a guest" : "Select a member");
  const fallback = input.authorKind === "guest" ? "Guest" : "Member";
  return { kind: input.authorKind, authorId, authorName: limitText(input.authorName?.trim() || fallback, 80) };
}

function cleanAdminBody(value: string) {
  const body = value.trim();
  const text = body.replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
  if (!text || commentTextLength(text) > bodyLimit || body.length > 50_000) throw new CommentValidationError("Invalid comment body");
  if (/<\s*\/?\s*(script|iframe|object|embed|style)\b/i.test(body) || /\son[a-z]+\s*=/i.test(body) || /javascript:/i.test(body)) {
    throw new CommentValidationError("Invalid comment body");
  }
  return body;
}

function cleanBody(value: string) {
  const body = value.trim();
  if (!body || commentTextLength(body) > bodyLimit) throw new CommentValidationError("Invalid comment body");
  return body;
}

function commentTextLength(value: string) {
  let length = 0;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff && index + 1 < value.length) {
      const next = value.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) index += 1;
    }
    length += 1;
  }
  return length;
}

function displayName(actor: CommentActor) {
  const name = actor.name?.trim();
  if (name) return limitText(name, 80);
  if (actor.kind === "guest") return "Guest";
  if (actor.kind === "member") return "Member";
  return "Anonymous";
}

function limitText(value: string, limit: number) {
  let length = 0;
  for (let index = 0; index < value.length; index += 1) {
    if (length === limit) return value.slice(0, index);
    const code = value.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff && index + 1 < value.length) {
      const next = value.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) index += 1;
    }
    length += 1;
  }
  return value;
}

async function requestFingerprint(actor: CommentActor, parentId: string | null, body: string) {
  const raw = JSON.stringify({ kind: actor.kind, accountId: actor.accountId, parentId, body });
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(raw)));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function encodeCursor(row: ItemRow) {
  return btoa(`${row.thread_id}|${row.parent_id ?? ""}|${row.created_at}|${row.id}`).replaceAll("=", "");
}

function decodeCursor(value: string, threadId: string, parentId: string | null) {
  try {
    const decoded = atob(value.padEnd(value.length + ((4 - (value.length % 4)) % 4), "="));
    const split = decoded.split("|");
    if (split.length !== 4 || split[0] !== threadId || split[1] !== (parentId ?? "") || !split[2] || !split[3]) throw new Error("invalid");
    return { createdAt: split[2], id: split[3] };
  } catch (error) {
    if (error instanceof CommentValidationError) throw error;
    throw new CommentValidationError("Invalid comment cursor");
  }
}

async function requiredItem(database: Database, id: string) {
  const db = orm(database);
  const row = await db.table("comment_items").where("id", id).first<ItemRow>();
  if (!row) throw new CommentUnavailableError(unavailable);
  return row;
}

function configKey(scope: "global" | "type" | "thread", targetType?: string, threadId?: string) {
  if (scope === "global") return commentSettingsKey();
  if (scope === "type") {
    if (!targetType) throw new CommentValidationError("Invalid comment policy key");
    commentTargetReader(targetType);
    return commentTypePolicyKey(targetType);
  }
  if (!threadId) throw new CommentValidationError("Invalid comment policy key");
  return commentThreadPolicyKey(threadId);
}

function configFailure(error: unknown): Error {
  if (error instanceof CommentConfigError || error instanceof CommentValidationError || error instanceof CommentConflictError) return error;
  if (isDatabaseConstraintError(error, "check")) return new CommentConflictError("Comment settings version conflict");
  if (error instanceof Error && error.message === "Config version is stale") return new CommentConflictError("Comment settings version conflict");
  if (error instanceof Error && error.message.startsWith("Invalid comment")) return new CommentConfigError(error.message);
  return error instanceof Error ? error : new CommentConfigError("Invalid comment settings");
}
