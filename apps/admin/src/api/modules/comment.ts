import { requestService } from "../http/function";

export const commentApi = Object.freeze({
  settings: Object.freeze({
    read: (input?: { scope?: string; targetType?: string; threadId?: string }) =>
      requestService<CommentSettingsView>("GET", "admin/comment/settings", input),
    update: (input: Record<string, unknown>) =>
      requestService<unknown>("PATCH", "admin/comment/settings", input),
    delete: (input: Record<string, unknown>) =>
      requestService<boolean>("DELETE", "admin/comment/settings", input),
  }),
  threads: Object.freeze({
    update: (input: { threadId: string; visibility: "visible" | "hidden"; expectedRevision: number }) =>
      requestService<CommentThread>("PATCH", "admin/comment/thread-update", input),
  }),
  activity: (input: { from: string; to: string; timeZone: string }) =>
    requestService<CommentActivityReport>("GET", "admin/comment/activity", input),
  comments: Object.freeze({
    list: (input?: {
      threadId?: string;
      targetType?: string;
      targetId?: string;
      page?: number;
      pageSize?: number;
      parentId?: string;
      rootId?: string;
      roots?: "1";
      authorKind?: "anonymous" | "guest" | "member" | "admin";
      state?: "visible" | "hidden" | "deleted";
      mark?: CommentMark;
    }) =>
      requestService<CommentItemPage>("GET", "admin/comment/list", input),
    mark: (input: { commentId: string; mark: CommentMark; expectedRevision: number }) =>
      requestService<CommentItem>("PATCH", "admin/comment/mark", input),
    moderate: (input: { commentId: string; state: "visible" | "hidden"; expectedRevision: number }) =>
      requestService<CommentItem>("PATCH", "admin/comment/moderate", input),
    delete: (input: { commentId: string; expectedRevision: number }) =>
      requestService<CommentItem>("DELETE", "admin/comment/delete", input),
    create: (input: {
      targetType?: string;
      targetId?: string;
      parentId?: string | null;
      authorKind: "anonymous" | "guest" | "member";
      authorId?: string | null;
      authorName?: string | null;
      body: string;
    }) => requestService<CommentItem>("POST", "admin/comment/create", input),
  }),
});

export type CommentMark = "pending" | "useful" | "spam";

export type CommentActivityMarks = { pending: number; useful: number; spam: number };

export type CommentActivityReport = {
  from: string;
  to: string;
  timezone: string;
  totals: { comments: number; replies: number; threads: number };
  marks: CommentActivityMarks;
  states: { visible: number; hidden: number; deleted: number };
  authors: { anonymous: number; guest: number; member: number; admin: number };
  series: { day: string; comments: number; replies: number }[];
  targets: { key: string; targetType: string; targetId: string; label: string; href: string | null; count: number }[];
};

export type CommentPolicy = {
  enabled: boolean;
  allowedAuthors: Array<"anonymous" | "guest" | "member">;
  allowReplies: boolean;
  allowAuthorEdit: boolean;
  allowAuthorDelete: boolean;
};

export type CommentSettingsView = {
  global: { version: number | null; value: unknown };
  type: { version: number | null; value: unknown } | null;
  thread: { version: number | null; value: unknown } | null;
  policy: CommentPolicy;
  quota: { windowSeconds: number; anonymousLimit: number; accountLimit: number };
};

export type CommentThread = {
  id: string;
  visibility: "visible" | "hidden";
  revision: number;
};

export type CommentItem = {
  id: string;
  threadId: string;
  parentId: string | null;
  authorKind: string;
  authorName: string;
  body: string;
  state: "visible" | "hidden" | "deleted";
  mark: CommentMark;
  revision: number;
  createdAt: string;
  replyToName: string | null;
  replyCount: number;
  threadVisibility?: "visible" | "hidden";
  threadRevision?: number;
  targetType?: string;
  targetId?: string;
  target?: {
    available: boolean;
    title: string;
    href: string | null;
    reason: string | null;
    moduleKey?: string | null;
  };
};

export type CommentItemPage = {
  items: CommentItem[];
  page: number;
  pageSize: number;
  total: number;
  marks: CommentActivityMarks;
};
