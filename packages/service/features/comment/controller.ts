import type { RequestContext } from "../../common/route/controller.ts";
import { ChallengeTicketError } from "../../common/challenge/service.ts";
import { resolveClientIp } from "../../common/geo/service.ts";
import {
  CommentConfigError,
  CommentConflictError,
  CommentForbiddenError,
  CommentRateLimitError,
  CommentUnavailableError,
  CommentValidationError,
} from "./errors.ts";
import {
  createAdminComment,
  createComment,
  deleteComment,
  deleteCommentByAdmin,
  deleteCommentConfig,
  listAdminComments,
  listPublicComments,
  markComment,
  moderateComment,
  readCommentSettingsView,
  readPublicCommentThread,
  updateComment,
  updateCommentThread,
  writeCommentConfig,
  type CommentActor,
  type CommentDeps,
} from "./service.ts";
import { defaultCommentQuota, defaultCommentPolicy } from "./settings.ts";
import { readCommentActivity } from "./report.ts";
import { commentValidator } from "./validator.ts";

const commentChallenge = { scene: "comment-create", method: "slider" } as const;
const anonymousActor = { kind: "anonymous", accountId: null, name: null } as const;

export async function readPublicThread(ctx: RequestContext) {
  const query = ctx.parse(commentValidator.publicThread, ctx.query, "query");
  return run(ctx, (deps) => readPublicCommentThread(deps, query.targetType, query.targetId, anonymousActor));
}

export async function readSessionThread(ctx: RequestContext) {
  const query = ctx.parse(commentValidator.publicThread, ctx.query, "query");
  const actor = sessionActor(ctx);
  return run(ctx, (deps) => readPublicCommentThread(deps, query.targetType, query.targetId, actor));
}

export async function listPublic(ctx: RequestContext) {
  const query = ctx.parse(commentValidator.publicList, ctx.query, "query");
  return run(ctx, (deps) => listPublicComments(deps, { ...query, parentId: query.parentId ?? null }));
}

export async function listSession(ctx: RequestContext) {
  const query = ctx.parse(commentValidator.publicList, ctx.query, "query");
  const actor = sessionActor(ctx);
  return run(ctx, (deps) => listPublicComments(deps, { ...query, parentId: query.parentId ?? null, actor }));
}

export async function createAnonymous(ctx: RequestContext) {
  const body = ctx.parse(commentValidator.anonymousCreate, ctx.body ?? {}, "body");
  return run(ctx, (deps) => createComment(deps, {
    actor: { kind: "anonymous", accountId: null, name: null },
    threadId: body.threadId,
    parentId: body.parentId ?? null,
    body: body.body,
    requestId: body.requestId,
    ticket: body.ticket,
  }));
}

export async function createSession(ctx: RequestContext) {
  const body = ctx.parse(commentValidator.sessionCreate, ctx.body ?? {}, "body");
  const actor = sessionActor(ctx);
  return run(ctx, (deps) => createComment(deps, {
    actor,
    threadId: body.threadId,
    parentId: body.parentId ?? null,
    body: body.body,
    requestId: body.requestId,
  }));
}

export async function updateSession(ctx: RequestContext) {
  const body = ctx.parse(commentValidator.sessionUpdate, ctx.body ?? {}, "body");
  const actor = sessionActor(ctx);
  return run(ctx, (deps) => updateComment(deps, { actor, ...body }));
}

export async function deleteSession(ctx: RequestContext) {
  const body = ctx.parse(commentValidator.sessionDelete, ctx.body ?? {}, "body");
  const actor = sessionActor(ctx);
  return run(ctx, (deps) => deleteComment(deps, { actor, ...body }));
}

export async function readSettings(ctx: RequestContext) {
  const query = ctx.parse(commentValidator.settingsRead, ctx.query, "query");
  return run(ctx, (deps) => readCommentSettingsView(deps, query.targetType, query.threadId), true);
}

export async function writeSettings(ctx: RequestContext) {
  const body = ctx.parse(commentValidator.settingsWrite, ctx.body ?? {}, "body");
  return run(ctx, async (deps) => {
    const current = body.scope === "global" ? await readCommentSettingsView(deps) : undefined;
    const value = body.scope === "global"
      ? {
          policy: { ...(current?.policy ?? defaultCommentPolicy), ...body.policy },
          quota: body.quota ?? current?.quota ?? defaultCommentQuota,
        }
      : body.policy;
    return writeCommentConfig(deps, { ...body, value });
  });
}

export async function removeSettings(ctx: RequestContext) {
  const body = ctx.parse(commentValidator.settingsDelete, ctx.body ?? {}, "body");
  return run(ctx, (deps) => deleteCommentConfig(deps, body));
}

export async function updateThread(ctx: RequestContext) {
  const body = ctx.parse(commentValidator.threadUpdate, ctx.body ?? {}, "body");
  return run(ctx, (deps) => updateCommentThread(deps, body.threadId, body.visibility, body.expectedRevision));
}

export async function readActivity(ctx: RequestContext) {
  const query = ctx.parse(commentValidator.activity, ctx.query, "query");
  return run(ctx, (deps) => readCommentActivity(deps.database, deps.config, query));
}

export async function listManaged(ctx: RequestContext) {
  const query = ctx.parse(commentValidator.adminList, ctx.query, "query");
  return run(ctx, (deps) => listAdminComments(deps, {
    threadId: query.threadId,
    targetType: query.targetType,
    targetId: query.targetId,
    authorKind: query.authorKind,
    state: query.state,
    mark: query.mark,
    parentId: query.parentId,
    rootId: query.rootId,
    roots: query.roots === "1",
    page: query.page,
    pageSize: query.pageSize,
  }));
}

export async function mark(ctx: RequestContext) {
  const body = ctx.parse(commentValidator.mark, ctx.body ?? {}, "body");
  return run(ctx, (deps) => markComment(deps, body.commentId, body.mark, body.expectedRevision));
}

export async function moderate(ctx: RequestContext) {
  const body = ctx.parse(commentValidator.moderate, ctx.body ?? {}, "body");
  return run(ctx, (deps) => moderateComment(deps, body.commentId, body.state, body.expectedRevision));
}

export async function removeComment(ctx: RequestContext) {
  const body = ctx.parse(commentValidator.adminDelete, ctx.body ?? {}, "body");
  return run(ctx, (deps) => deleteCommentByAdmin(deps, body.commentId, body.expectedRevision));
}

export async function createManaged(ctx: RequestContext) {
  const body = ctx.parse(commentValidator.adminCreate, ctx.body ?? {}, "body");
  return run(ctx, (deps) => createAdminComment(deps, body));
}

function sessionActor(ctx: RequestContext): CommentActor {
  const audience = ctx.mate.audience === "member" ? "member" : ctx.mate.audience === "guest" ? "guest" : undefined;
  const auth = ctx.state.auth;
  if (!audience || !auth || auth.audience !== audience) {
    ctx.fail(401, "auth_session_invalid", "Authentication is invalid");
  }
  return { kind: audience, accountId: auth.accountId, name: auth.user.name };
}

async function run(ctx: RequestContext, action: (deps: CommentDeps) => Promise<unknown>, readingConfig = false) {
  try {
    const deps: CommentDeps = {
      database: await ctx.app.database(),
      config: await ctx.app.config(),
      cache: await ctx.app.cache(),
      source: resolveClientIp(ctx) ?? "unknown",
      consumeTicket: async (ticket) => {
        await (await ctx.app.challenge()).consumeTicket(commentChallenge, ticket);
      },
    };
    return ctx.json(await action(deps));
  } catch (error) {
    fail(ctx, error, readingConfig);
  }
}

function fail(ctx: RequestContext, error: unknown, readingConfig: boolean): never {
  if (error instanceof CommentUnavailableError) ctx.fail(404, "comment_unavailable", error.message);
  if (error instanceof CommentForbiddenError) ctx.fail(403, "comment_forbidden", error.message);
  if (error instanceof CommentConflictError) ctx.fail(409, "comment_conflict", error.message);
  if (error instanceof CommentRateLimitError) ctx.fail(429, "comment_rate_limited", error.message);
  if (error instanceof CommentValidationError) ctx.fail(400, "comment_invalid", error.message);
  if (error instanceof ChallengeTicketError) ctx.fail(400, "comment_challenge", "Complete the challenge before commenting");
  if (error instanceof CommentConfigError) {
    ctx.fail(readingConfig ? 500 : 400, "comment_config_invalid", "Comment settings are invalid");
  }
  throw error;
}
