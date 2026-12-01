import { defineValidator } from "../../common/route/validator.ts";
import { commentAuthorKinds, commentMarks } from "./settings.ts";

const listedAuthorKind = ["anonymous", "guest", "member", "admin"] as const;
const itemState = ["visible", "hidden", "deleted"] as const;
const visibility = ["visible", "hidden"] as const;
const scope = ["global", "type", "thread"] as const;

export const commentValidator = defineValidator((s) => {
  const page = s.single(s.coerce.integer().min(1)).default(1);
  const pageSize = s.single(s.coerce.integer().min(1).max(100)).default(20);
  const targetType = s.string().trim().min(1).max(64);
  const targetId = s.string().trim().min(1).max(128);
  const threadId = s.string().uuid();
  const commentId = s.string().uuid();
  const body = s.string().max(10_000);
  const requestId = s.string().uuid();
  const expectedRevision = s.integer().min(1);
  const policy = s.object({
    enabled: s.boolean().optional(),
    allowedAuthors: s.array(s.enum(commentAuthorKinds)).optional(),
    allowReplies: s.boolean().optional(),
    allowAuthorEdit: s.boolean().optional(),
    allowAuthorDelete: s.boolean().optional(),
  });
  return {
    publicThread: s.object({
      targetType: s.single(targetType),
      targetId: s.single(targetId),
    }),
    publicList: s.object({
      threadId: s.single(threadId),
      parentId: s.single(s.string().uuid()).optional(),
      cursor: s.single(s.string().trim().min(1).max(512)).optional(),
      limit: s.single(s.coerce.integer().min(1).max(100)).default(20),
    }),
    anonymousCreate: s.object({
      threadId,
      parentId: s.string().uuid().nullable().optional(),
      body,
      requestId,
      ticket: s.string().trim().min(1).max(512).optional(),
    }),
    sessionCreate: s.object({
      threadId,
      parentId: s.string().uuid().nullable().optional(),
      body,
      requestId,
    }),
    sessionUpdate: s.object({ commentId, body, expectedRevision }),
    sessionDelete: s.object({ commentId, expectedRevision }),
    settingsRead: s.object({
      scope: s.single(s.enum(scope)).default("global"),
      targetType: s.single(targetType).optional(),
      threadId: s.single(threadId).optional(),
    }),
    settingsWrite: s.object({
      scope: s.enum(scope),
      targetType: targetType.optional(),
      threadId: threadId.optional(),
      policy: policy.optional(),
      quota: s.object({
        windowSeconds: s.integer().min(1).max(3600),
        anonymousLimit: s.integer().min(1).max(1000),
        accountLimit: s.integer().min(1).max(1000),
      }).optional(),
      expectedVersion: s.integer().min(1).optional(),
    }),
    settingsDelete: s.object({
      scope: s.enum(scope),
      targetType: targetType.optional(),
      threadId: threadId.optional(),
      expectedVersion: s.integer().min(1).optional(),
    }),
    threadUpdate: s.object({ threadId, visibility: s.enum(visibility), expectedRevision }),
    activity: s.object({
      from: s.single(s.string().date()),
      to: s.single(s.string().date()),
      timeZone: s.single(s.string().trim().min(1).max(64)),
    }),
    adminList: s.object({
      threadId: s.single(threadId).optional(),
      targetType: s.single(targetType).optional(),
      targetId: s.single(targetId).optional(),
      authorKind: s.single(s.enum(listedAuthorKind)).optional(),
      state: s.single(s.enum(itemState)).optional(),
      parentId: s.single(s.string().uuid()).optional(),
      rootId: s.single(s.string().uuid()).optional(),
      roots: s.single(s.enum(["1"] as const)).optional(),
      mark: s.single(s.enum(commentMarks)).optional(),
      page,
      pageSize,
    }),
    moderate: s.object({ commentId, state: s.enum(["visible", "hidden"] as const), expectedRevision }),
    mark: s.object({ commentId, mark: s.enum(commentMarks), expectedRevision }),
    adminDelete: s.object({ commentId, expectedRevision }),
    adminCreate: s.object({
      targetType: targetType.optional(),
      targetId: targetId.optional(),
      parentId: s.string().uuid().nullable().optional(),
      authorKind: s.enum(["anonymous", "guest", "member"] as const),
      authorId: s.string().uuid().nullable().optional(),
      authorName: s.string().trim().max(128).optional(),
      body: s.string().max(50_000),
    }),
  };
});
