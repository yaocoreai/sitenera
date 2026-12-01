import type { AppDataToolbarAction } from "@admin/common/data/types";
import { t, msg } from "@admin/common/i18n";


export const commentPageSizeOptions = [10, 20, 50, 100] as const;
export const commentDefaultPageSize = 20;

export const COMMENT_ITEMS_MENU_NODE_KEY = "comment-items";
export const COMMENT_ACTIVITY_MENU_NODE_KEY = "comment-activity";
export const COMMENT_SETTINGS_MENU_NODE_KEY = "comment-settings";

export const commentItemStates = ["visible", "hidden", "deleted"] as const;
export const commentAuthorKinds = ["anonymous", "guest", "member", "admin"] as const;
export const commentMarks = ["pending", "useful", "spam"] as const;
export type CommentMark = (typeof commentMarks)[number];

const targetTypeLimit = 64;
const targetIdLimit = 128;
const moduleReferencePrefix = "module.";

export const commentSiteTargetType = "cms.site";
export const commentSiteTargetId = "site";
export const commentEntryTargetType = "cms.entry";

export function commentTargetFromAssociation(values: {
  association: "all" | "site" | "entry";
  entry: { id: string; reference: string } | null;
}) {
  if (values.association === "all") return { targetType: "", targetId: "" };
  if (values.association === "site") {
    return { targetType: commentSiteTargetType, targetId: commentSiteTargetId };
  }
  const targetId = values.entry?.id.trim() ?? "";
  const reference = values.entry?.reference.trim() ?? "";
  if (
    !targetId
    || targetId.length > targetIdLimit
    || !reference.startsWith(moduleReferencePrefix)
    || reference.length === moduleReferencePrefix.length
  ) {
    return undefined;
  }
  return { targetType: commentEntryTargetType, targetId };
}

export function commentItemState(value: string) {
  return commentItemStates.find((state) => state === value.trim()) ?? "";
}

export function commentAuthorKind(value: string) {
  return commentAuthorKinds.find((kind) => kind === value.trim()) ?? "";
}

export function commentMark(value: string) {
  return commentMarks.find((mark) => mark === value.trim()) ?? "";
}

export function commentMarkLabel(mark: string) {
  if (mark === "useful") return msg("Useful");
  if (mark === "spam") return msg("Spam");
  return msg("Pending");
}

export function commentMarkFilterOptions() {
  return [
    { label: msg("All marks"), value: "all" },
    ...commentMarks.map((mark) => ({ label: commentMarkLabel(mark), value: mark })),
  ];
}

export function commentMarkActions(prefix: string, onMark: (mark: CommentMark) => void): AppDataToolbarAction[] {
  return commentMarks.map((mark) => ({
    key: `${prefix}-${mark}`,
    label: t("Mark {mark}", { mark: t(commentMarkLabel(mark)) }),
    onClick: () => onMark(mark),
  }));
}

export function commentRootListInput(input: {
  targetType: string;
  targetId: string;
  authorKind: string;
  state: string;
  mark: string;
  page: number;
  pageSize?: number;
}) {
  const targetType = input.targetType.trim();
  const targetId = input.targetId.trim();
  const state = commentChoice(input.state, commentItemState);
  const authorKind = commentChoice(input.authorKind, commentAuthorKind);
  const mark = commentChoice(input.mark, commentMark);
  if (input.state.trim() && input.state.trim() !== "all" && !state) {
    return { ok: false as const, message: msg("State is not a comment state.") };
  }
  if (input.authorKind.trim() && input.authorKind.trim() !== "all" && !authorKind) {
    return { ok: false as const, message: msg("Author is not a comment author.") };
  }
  if (input.mark.trim() && input.mark.trim() !== "all" && !mark) {
    return { ok: false as const, message: msg("Mark is not a comment mark.") };
  }
  if (targetType.length > targetTypeLimit) return { ok: false as const, message: msg("Target type must be 64 characters or less.") };
  if (targetId.length > targetIdLimit) return { ok: false as const, message: msg("Target id must be 128 characters or less.") };
  if (Boolean(targetType) !== Boolean(targetId)) return { ok: false as const, message: msg("Select a module entry.") };
  return {
    ok: true as const,
    input: {
      page: input.page,
      pageSize: input.pageSize ?? commentDefaultPageSize,
      roots: "1" as const,
      ...(targetType ? { targetType, targetId } : {}),
      ...(state ? { state: state as "visible" | "hidden" | "deleted" } : {}),
      ...(authorKind ? { authorKind: authorKind as (typeof commentAuthorKinds)[number] } : {}),
      ...(mark ? { mark: mark as CommentMark } : {}),
    },
  };
}

export function commentItemsQueryKey(query?: Readonly<Record<string, unknown>>) {
  return query ? ["comment", "items", query] as const : ["comment", "items"] as const;
}

export function commentReplyListKey(rootId: string, page: number, pageSize: number) {
  return ["comment", "items", "replies", rootId, page, pageSize] as const;
}

export function commentPreviewText(body: string) {
  return body
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, "\"")
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&amp;/gi, "&")
    .replace(/\s+/g, " ")
    .trim();
}

export function commentReplyLabel(authorName: string, replyToName: string | null) {
  const author = authorName.trim() || t("Removed");
  if (replyToName === null) return `@${author}`;
  return t("@{author} replied to @{replyTo}", { author, replyTo: replyToName.trim() || t("Removed") });
}

export function toErrorMessage(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? t(error.message) : t(fallback);
}

export function isCommentSettingsConflict(error: unknown) {
  if (!error || typeof error !== "object") return false;
  const status = "status" in error ? error.status : undefined;
  const message = "message" in error && typeof error.message === "string" ? error.message : "";
  return status === 409 && /version conflict/i.test(message);
}

function commentChoice(value: string, parse: (value: string) => string) {
  const text = value.trim();
  if (!text || text === "all") return "";
  return parse(text);
}
