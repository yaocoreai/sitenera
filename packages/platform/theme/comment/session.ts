import { browserIdentity, type CmsIdentity } from "../identity.client.ts";


export type CommentAudience = "anonymous" | "guest" | "member";

export type CommentThreadView = {
  thread: { id: string } | null;
  policy?: {
    enabled?: boolean;
    allowReplies?: boolean;
    allowAuthorEdit?: boolean;
    allowAuthorDelete?: boolean;
    allowedAuthors?: CommentAudience[];
    canCreate?: boolean;
  };
};

export type CommentRecord = {
  id: string;
  parentId: string | null;
  authorName: string;
  authorKind: string;
  body: string;
  placeholder: boolean;
  createdAt: string;
  editedAt: string | null;
  revision: number;
  hasReplies: boolean;
  actions?: { edit: boolean; delete: boolean };
};

export type CommentPage = { items: CommentRecord[]; nextCursor: string | null };

export type CommentResult<T = unknown> = {
  ok: boolean;
  status: number;
  data?: T;
  message: string;
  code: string;
};

export type OpenedCommentThread = {
  audience: CommentAudience;
  sessions: { member: boolean; guest: boolean };
  view: CommentThreadView | undefined;
  message?: string;
};

export function commentTextLength(value: string) {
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

export function offerGuestSession(input: { allowedGuest: boolean; guestSession: boolean }) {
  return input.allowedGuest && !input.guestSession;
}

export function commentPostingAudience(
  allowed: readonly CommentAudience[],
  asMember: boolean,
  manageComment: boolean,
): CommentAudience | undefined {
  if (asMember && allowed.includes("member")) return "member";
  if (allowed.includes("guest") && (manageComment || !allowed.includes("anonymous"))) return "guest";
  if (allowed.includes("anonymous")) return "anonymous";
  return undefined;
}

export function commentComposerNotice(input: {
  allowed: readonly CommentAudience[];
  memberSession: boolean;
  guestSession: boolean;
}) {
  const available = (input.memberSession && input.allowed.includes("member"))
    || (input.guestSession && input.allowed.includes("guest"))
    || input.allowed.includes("anonymous");
  if (available || offerGuestSession({ allowedGuest: input.allowed.includes("guest"), guestSession: input.guestSession })) return "";
  if (input.allowed.includes("member") && !input.memberSession) return "Sign in to comment.";
  return "Commenting is not available.";
}

export function commentCreateRetry(status: number, message: string, code = "") {
  if (status === 409 && /request conflict/i.test(message)) return "replace";
  if (code === "comment_challenge") return "replace";
  if (status === 409 && /thread changed/i.test(message)) return "replace";
  return "keep";
}

export function anonymousRequestAfterChallenge(outcome: "ticket" | "cancelled" | "failed" | "unavailable") {
  return outcome === "failed" ? "replace" : "keep";
}

export function anonymousPostStep(input: {
  requestSent: boolean;
  replay?: { ok: boolean; code: string; message: string };
}): "slider" | "send" | "slider-then-send" {
  if (!input.requestSent) return "slider";
  if (input.replay && !input.replay.ok && input.replay.code === "comment_invalid" && input.replay.message === "Complete the challenge before commenting") {
    return "slider-then-send";
  }
  return "send";
}

export function preferCommentItem<T extends { revision: number }>(stored: T | undefined, incoming: T) {
  if (stored && stored.revision > incoming.revision) return stored;
  return incoming;
}

export function visibleCommentActions<T>(preview: boolean, actions: T | undefined): T | undefined {
  if (preview) return undefined;
  return actions;
}

export async function openCommentThread(
  targetType: string,
  targetId: string,
  identity: CmsIdentity = browserIdentity(),
  preview = false,
): Promise<OpenedCommentThread> {
  const query = new URLSearchParams({ targetType, targetId });
  const state = preview ? null : (await identity.read()).sessions;
  const sessions = { member: state?.member === true, guest: state?.guest === true };
  const action = `thread?${query}`;
  let response: CommentResult<CommentThreadView> | undefined;
  for (const kind of ["member", "guest"] as const) {
    if (!sessions[kind]) continue;
    const sessionResponse = await requestComment<CommentThreadView>(kind, "GET", action);
    if (sessionResponse.status !== 401) {
      response = sessionResponse;
      break;
    }
    sessions[kind] = false;
  }
  response ??= await requestComment<CommentThreadView>("anonymous", "GET", action);
  const allowed = response.data?.policy?.allowedAuthors ?? [];
  const audience = sessions.member && allowed.includes("member")
    ? "member"
    : sessions.guest && allowed.includes("guest")
      ? "guest"
      : "anonymous";
  return { audience, sessions, view: response.data, message: response.status === 404 ? "" : response.message };
}

export function requestComment<T = unknown>(audience: CommentAudience, method: string, action: string, body?: unknown) {
  return requestJson<T>(`/_/${audience === "anonymous" ? "public" : audience}/comment/${action}`, method, body);
}

async function requestJson<T>(url: string, method: string, body?: unknown): Promise<CommentResult<T>> {
  const response = await fetch(url, {
    method,
    credentials: "include",
    headers: { accept: "application/json", ...(method === "GET" ? {} : { "content-type": "application/json" }) },
    body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
  });
  const data = await readData(response);
  if (!response.ok) {
    return { ok: false, status: response.status, data: undefined, message: messageOf(data), code: typeof data.code === "string" ? data.code : "" };
  }
  if (method !== "GET" && !isCommentReceipt(data, body)) {
    return { ok: false, status: response.status, data: undefined, message: "", code: "" };
  }
  return { ok: true, status: response.status, data: data as T, message: "", code: "" };
}

function isCommentReceipt(data: Record<string, unknown>, body: unknown) {
  const expectedId = (body as { commentId?: unknown } | null | undefined)?.commentId;
  return typeof data.id === "string" && data.id.length > 0
    && (expectedId === undefined || data.id === expectedId)
    && typeof data.revision === "number" && Number.isSafeInteger(data.revision) && data.revision > 0
    && typeof data.body === "string"
    && typeof data.placeholder === "boolean"
    && typeof data.authorName === "string"
    && typeof data.authorKind === "string"
    && (data.editedAt === null || typeof data.editedAt === "string");
}

function messageOf(data: Record<string, unknown>) {
  return typeof data.message === "string" ? data.message : "";
}

async function readData(response: Response) {
  const parsed = await response.json().catch(() => undefined) as { data?: Record<string, unknown>; error?: { code?: string; message?: string } } | undefined;
  if (!response.ok) return { message: parsed?.error?.message || "", code: parsed?.error?.code || "" };
  return parsed?.data ?? {};
}
