import { openSliderChallenge } from "@platform/theme/challenge/client.ts";
import { browserIdentity } from "../identity.client.ts";
import {
  anonymousPostStep,
  anonymousRequestAfterChallenge,
  commentComposerNotice,
  commentCreateRetry,
  commentPostingAudience,
  commentTextLength,
  openCommentThread,
  preferCommentItem,
  requestComment,
  visibleCommentActions,
  type CommentAudience as Audience,
  type CommentPage,
  type CommentRecord as CommentItem,
} from "./session.ts";

const shownComments = new Map<string, CommentItem>();

export function mountComment(root: HTMLElement) {
  if (root.dataset.commentMounted === "1") return;
  const targetType = root.dataset.targetType || "";
  const targetId = root.dataset.targetId || "";
  const listNode = root.querySelector<HTMLElement>("[data-comment-list]");
  const formNode = root.querySelector<HTMLFormElement>("[data-comment-form]");
  const message = root.querySelector<HTMLElement>("[data-comment-message]");
  if (!targetType || !targetId || !listNode || !formNode || !message) return;
  const list = listNode;
  const form = formNode;
  root.dataset.commentMounted = "1";
  const preview = root.dataset.preview === "true";
  const identity = browserIdentity();
  const identities = form.querySelector<HTMLElement>("[data-comment-identities]") ?? document.createElement("div");
  if (!identities.isConnected) {
    identities.className = "mb-2 flex flex-wrap gap-2";
    form.prepend(identities);
  }
  let asMember = false;
  let manageComment = false;
  let canOfferManagement = false;
  let allowed: Audience[] = [];
  let sessions = { member: false, guest: false };
  let threadId = "";
  let replyParent = "";
  let allowReplies = true;
  let enabled = false;
  let requestId = "";
  let requestSent = false;
  let posting = false;

  const show = (text: string) => {
    message.textContent = text;
  };
  const syncReplyCancel = () => {
    let cancel = form.querySelector<HTMLButtonElement>("[data-comment-cancel-reply]");
    if (!replyParent || form.hidden) {
      cancel?.remove();
      return;
    }
    if (!cancel) {
      cancel = document.createElement("button");
      cancel.type = "button";
      cancel.dataset.commentCancelReply = "";
      cancel.className = "text-[13px] font-medium text-primary hover:underline";
      cancel.textContent = "Cancel reply";
      cancel.addEventListener("click", () => replyTo(""));
    }
    identities.append(cancel);
  };
  const replyTo = (id: string) => {
    replyParent = id;
    const target = id ? shownComments.get(id) : undefined;
    const targetName = target ? commentDisplayName(target) : "";
    show(id ? (targetName ? `Replying to ${targetName}` : "Replying to this comment.") : "");
    syncReplyCancel();
    form.querySelector<HTMLTextAreaElement>("[data-comment-body]")?.focus();
  };

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (posting || preview || !threadId) return;
    const postedAudience = postingAudience();
    if (!postedAudience) return;
    const field = form.querySelector<HTMLTextAreaElement>("[data-comment-body]");
    const body = field?.value ?? "";
    const trimmed = body.trim();
    if (!trimmed) {
      show("Write a comment first.");
      return;
    }
    if (commentTextLength(trimmed) > 5000) {
      show("Invalid comment body.");
      return;
    }
    if (!requestId) requestId = crypto.randomUUID();
    const submit = form.querySelector<HTMLButtonElement>("button[type=submit]");
    try {
      posting = true;
      paintIdentities();
      const postedParent = replyParent;
      if (postedAudience === "guest" && !sessions.guest) {
        try {
          const established = await identity.ensureGuest();
          if (!established.sessions?.guest) throw new Error("Could not read the visitor session.");
          sessions = { ...established.sessions };
        } catch (error) {
          show(error instanceof Error ? error.message : "Could not start a visitor session.");
          return;
        }
      }
      const payload = {
        threadId,
        parentId: postedParent || null,
        body,
        requestId,
      };
      let created: Awaited<ReturnType<typeof requestComment>>;
      if (postedAudience !== "anonymous") {
        requestSent = true;
        created = await requestComment(postedAudience, "POST", "create", payload);
      } else if (anonymousPostStep({ requestSent }) === "slider") {
        const check = await challenge(submit ?? root, root, requestId, show);
        if (!check.ticket) {
          releaseFailedChallenge(check.outcome);
          return;
        }
        requestSent = true;
        created = await requestComment(postedAudience, "POST", "create", { ...payload, ticket: check.ticket });
      } else {
        requestSent = true;
        created = await requestComment(postedAudience, "POST", "create", payload);
        const replay = created.ok
          ? { ok: true as const, code: "", message: "" }
          : { ok: false as const, code: created.code, message: created.message };
        if (anonymousPostStep({ requestSent: true, replay }) === "slider-then-send") {
          const check = await challenge(submit ?? root, root, requestId, show);
          if (!check.ticket) {
            releaseFailedChallenge(check.outcome);
            return;
          }
          created = await requestComment(postedAudience, "POST", "create", { ...payload, ticket: check.ticket });
        }
      }
      if (created.status === 401) {
        if (postedAudience === "guest") sessions.guest = false;
        show(postedAudience === "guest" ? "Your visitor session expired. Try posting again." : "Sign in again before commenting.");
        return;
      }
      if (!created.ok) {
        if (commentCreateRetry(created.status, created.message, created.code) === "replace") {
          requestId = "";
          requestSent = false;
        }
        show(created.message || "Could not post this comment.");
        return;
      }
      const createdId = typeof (created.data as CommentItem | undefined)?.id === "string" ? (created.data as CommentItem).id : "";
      const listed = await render(list, viewerAudience(), threadId, postedParent, canReply(), replyTo, show, createdId);
      if (listed === "failed") return;
      requestId = "";
      requestSent = false;
      const sameDraft = !field || field.value === body;
      const sameTarget = replyParent === postedParent;
      if (field && sameDraft && sameTarget) field.value = "";
      if (sameDraft && sameTarget) replyTo("");
      if ((listed === "unlocated" || listed === "superseded") && sameTarget) show("Your comment was posted.");
    } catch {
      show("Could not post this comment.");
    } finally {
      posting = false;
      paintIdentities();
    }
  });

  void (async () => {
    let opened: Awaited<ReturnType<typeof openCommentThread>>;
    try {
      opened = await openCommentThread(targetType, targetId, identity, preview);
    } catch {
      root.hidden = false;
      show("Could not load comments.");
      return;
    }
    if (!opened.view?.thread?.id) {
      if (opened.message) {
        root.hidden = false;
        show(opened.message);
        return;
      }
      root.hidden = true;
      return;
    }
    sessions = { ...opened.sessions };
    asMember = opened.audience === "member";
    allowed = opened.view.policy?.allowedAuthors ?? [];
    canOfferManagement = allowed.includes("guest") && allowed.includes("anonymous")
      && Boolean(opened.view.policy?.allowAuthorEdit || opened.view.policy?.allowAuthorDelete);
    threadId = opened.view.thread.id;
    allowReplies = opened.view.policy?.allowReplies !== false;
    enabled = opened.view.policy?.enabled === true;
    root.hidden = false;
    paintIdentities();
    if (preview) show("Preview does not post comments.");
    await render(list, viewerAudience(), threadId, "", canReply(), replyTo, show);
    if (preview) return;
    let initial = true;
    const unsubscribe = identity.subscribe((snapshot) => {
      if (!root.isConnected) {
        queueMicrotask(() => unsubscribe());
        return;
      }
      const next = snapshot.sessions;
      const unchanged = next?.member === sessions.member && next.guest === sessions.guest;
      const first = initial;
      initial = false;
      if (!next || (first && unchanged)) return;
      if (next.member !== sessions.member) asMember = next.member && allowed.includes("member");
      sessions = { ...next };
      if (posting) return;
      requestId = "";
      requestSent = false;
      paintIdentities();
      void render(list, viewerAudience(), threadId, replyParent, canReply(), replyTo, show);
    });
  })();

  function paintIdentities() {
    identities.replaceChildren();
    form.hidden = preview || !enabled;
    if (form.hidden) return;
    const modes = [
      ...(commentPostingAudience(allowed, false, false) ? [false] : []),
      ...(sessions.member && allowed.includes("member") ? [true] : []),
    ];
    for (const memberMode of modes) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = memberMode ? "User" : "Visitor";
      button.className = memberMode === asMember
        ? "h-7 rounded-full bg-ink px-3 text-[13px] font-bold text-background"
        : "h-7 rounded-full border border-hairline px-3 text-[13px] font-bold text-foreground hover:bg-surface disabled:text-muted";
      button.disabled = posting || memberMode === asMember;
      button.addEventListener("click", () => {
        if (posting) return;
        asMember = memberMode;
        requestId = "";
        requestSent = false;
        if (!canReply()) replyTo("");
        paintIdentities();
        if (threadId) void render(list, viewerAudience(), threadId, replyParent, canReply(), replyTo, show);
      });
      identities.append(button);
    }
    if (!asMember && canOfferManagement) {
      const label = document.createElement("label");
      label.className = "inline-flex items-center gap-2 text-[13px] text-muted";
      const control = document.createElement("input");
      control.type = "checkbox";
      control.checked = manageComment;
      control.disabled = posting;
      control.addEventListener("change", () => {
        manageComment = control.checked;
        requestId = "";
        requestSent = false;
      });
      label.append(control, "Let me manage this comment later");
      identities.append(label);
    } else if (postingAudience() === "guest" && !sessions.guest) {
      const notice = document.createElement("span");
      notice.className = "self-center text-[13px] text-muted";
      notice.textContent = "Posting starts a visitor session.";
      identities.append(notice);
    }
    const field = form.querySelector<HTMLTextAreaElement>("[data-comment-body]");
    const submit = form.querySelector("button[type=submit]");
    const ready = postingAudience() !== undefined;
    if (field) field.disabled = !ready;
    if (submit instanceof HTMLButtonElement) submit.disabled = posting || !ready;
    const mark = form.querySelector("[data-comment-composer-avatar]");
    if (mark) mark.textContent = ready ? commentInitial(asMember ? "User" : "Visitor") : "";
    syncReplyCancel();
    const notice = commentComposerNotice({
      allowed,
      memberSession: sessions.member,
      guestSession: sessions.guest,
    });
    if (notice) show(notice);
  }

  function postingAudience() {
    return commentPostingAudience(allowed, asMember && sessions.member, manageComment);
  }

  function viewerAudience(): Audience {
    return asMember && sessions.member ? "member" : sessions.guest ? "guest" : "anonymous";
  }

  function canReply() {
    return allowReplies && enabled && !preview && postingAudience() !== undefined;
  }

  function releaseFailedChallenge(outcome: "ticket" | "cancelled" | "failed" | "unavailable") {
    if (anonymousRequestAfterChallenge(outcome) !== "replace") return;
    requestId = "";
    requestSent = false;
  }
}

async function render(
  list: HTMLElement,
  audience: Audience,
  threadId: string,
  parentId: string,
  allowReplies: boolean,
  replyTo: (id: string) => void,
  show: (text: string) => void,
  revealId = "",
) {
  const gate = beginCommentListRender(list);
  const report = (text: string) => {
    if (gate.canApply()) show(text);
  };
  const data = await loadPage(audience, threadId, parentId, undefined, report);
  if (!gate.canApply()) return "superseded" as const;
  if (!data) return "failed" as const;
  const draft = heldCommentDraft(list);
  holdCommentDraft(list, draft);
  list.replaceChildren();
  gate.markApplied();
  const parent = parentId ? shownComments.get(parentId) : undefined;
  let pageHost: HTMLElement = list;
  let branch: HTMLElement | null = null;
  if (parentId) {
    const back = document.createElement("button");
    back.type = "button";
    back.className = "px-4 py-3 text-[15px] text-primary hover:underline";
    back.textContent = "Back to comments";
    back.addEventListener("click", () => {
      replyTo("");
      void render(list, audience, threadId, "", allowReplies, replyTo, show);
    });
    list.append(back);
    const preview = list.closest<HTMLElement>("[data-comment-root]")?.dataset.preview === "true";
    if (parent) {
      branch = commentNode(parent, audience, threadId, allowReplies, replyTo, show, preview, gate.serial, "");
      const nested = document.createElement("div");
      nested.dataset.commentChildren = "";
      branch.append(nested);
      list.append(branch);
      pageHost = nested;
    }
  }
  const seen = new Set<string>();
  const parentName = parent ? commentDisplayName(parent) : "";
  const paintBranch = () => {
    if (!branch || !pageHost.querySelector("[data-comment-id]")) return;
    const replies = [...branch.querySelectorAll("button")].find((button) => button.closest("[data-comment-id]") === branch && commentButtonLabel(button) === "Replies");
    if (replies instanceof HTMLButtonElement) {
      setCommentButtonLabel(replies, "Hide replies");
      replies.querySelector("svg")?.classList.add("rotate-180");
    }
    syncThreadLine(branch);
  };
  paintPage(pageHost, data, audience, threadId, parentId, allowReplies, seen, replyTo, show, gate.serial, parentName);
  paintBranch();
  restoreOpenCommentDraft(list, draft);
  let cursor = data.nextCursor;
  let guard = 0;
  const anchor = draft ? pageAnchor(parentId, draft) : "";
  while (cursor && guard < 10 && ((revealId && !seen.has(revealId)) || (anchor && !seen.has(anchor)))) {
    const next = await loadPage(audience, threadId, parentId, cursor, report);
    if (!gate.canApply()) return seen.has(revealId) ? "shown" as const : "superseded" as const;
    if (!next) {
      if (revealId && !seen.has(revealId)) return "unlocated" as const;
      break;
    }
    removeMore(pageHost);
    paintPage(pageHost, next, audience, threadId, parentId, allowReplies, seen, replyTo, show, gate.serial, parentName);
    paintBranch();
    restoreOpenCommentDraft(list, draft);
    cursor = next.nextCursor;
    guard += 1;
  }
  if (draft?.ancestors.length && gate.canApply()) {
    await expandCommentDraft(list, draft, audience, threadId, allowReplies, replyTo, show, gate.serial);
  }
  if (gate.canApply() && draft && restoreOpenCommentDraft(list, draft)) holdCommentDraft(list, undefined);
  if (revealId && !seen.has(revealId)) return "unlocated" as const;
  return "shown" as const;
}

function pageAnchor(parentId: string, draft: { id: string; ancestors: string[] }) {
  if (!parentId) return draft.ancestors[0] || draft.id;
  if (draft.id === parentId) return "";
  const index = draft.ancestors.indexOf(parentId);
  if (index < 0) return draft.id;
  return draft.ancestors[index + 1] || draft.id;
}

function removeMore(list: HTMLElement) {
  for (const button of list.querySelectorAll(":scope > button")) {
    if (button.textContent === "More") button.remove();
  }
}

async function appendPage(
  list: HTMLElement,
  audience: Audience,
  threadId: string,
  parentId: string,
  cursor: string | undefined,
  allowReplies: boolean,
  seen: Set<string>,
  replyTo: (id: string) => void,
  show: (text: string) => void,
  appliedSerial: number,
  parentName = "",
) {
  const stillThere = () => commentListStillApplied(list, appliedSerial);
  const data = await loadPage(audience, threadId, parentId, cursor, (text) => {
    if (stillThere()) show(text);
  });
  if (!stillThere()) return false;
  if (!data) return false;
  paintPage(list, data, audience, threadId, parentId, allowReplies, seen, replyTo, show, appliedSerial, parentName);
  return true;
}

async function loadPage(
  audience: Audience,
  threadId: string,
  parentId: string,
  cursor: string | undefined,
  show: (text: string) => void,
) {
  const query = new URLSearchParams({ threadId, limit: "20" });
  if (parentId) query.set("parentId", parentId);
  if (cursor) query.set("cursor", cursor);
  let page: Awaited<ReturnType<typeof requestComment<CommentPage>>>;
  try {
    page = await requestComment<CommentPage>(audience, "GET", `list?${query.toString()}`);
  } catch {
    show("Could not load comments.");
    return null;
  }
  if (page.status === 401) {
    show("Sign in again before commenting.");
    return null;
  }
  if (!page.ok || !page.data) {
    show((page.ok ? "" : page.message) || "Could not load comments.");
    return null;
  }
  return page.data as CommentPage;
}

function paintPage(
  list: HTMLElement,
  data: CommentPage,
  audience: Audience,
  threadId: string,
  parentId: string,
  allowReplies: boolean,
  seen: Set<string>,
  replyTo: (id: string) => void,
  show: (text: string) => void,
  appliedSerial: number,
  parentName = "",
) {
  const preview = list.closest<HTMLElement>("[data-comment-root]")?.dataset.preview === "true";
  for (const item of data.items ?? []) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    const current = preferCommentItem(shownComments.get(item.id), item);
    if (current === item) shownComments.set(item.id, item);
    list.append(commentNode(current, audience, threadId, allowReplies, replyTo, show, preview, appliedSerial, parentName));
  }
  if (data.nextCursor) {
    const more = document.createElement("button");
    more.type = "button";
    more.className = "w-full py-3 text-center text-[15px] text-primary hover:bg-surface";
    more.textContent = "More";
    more.addEventListener("click", async () => {
      if (more.disabled) return;
      more.disabled = true;
      const loaded = await appendPage(list, audience, threadId, parentId, data.nextCursor ?? undefined, allowReplies, seen, replyTo, show, appliedSerial, parentName);
      if (!loaded && more.isConnected) more.disabled = false;
      else more.remove();
    });
    list.append(more);
  }
  syncThreadContainer(list);
}

function commentNode(
  item: CommentItem,
  audience: Audience,
  threadId: string,
  allowReplies: boolean,
  replyTo: (id: string) => void,
  show: (text: string) => void,
  preview: boolean,
  appliedSerial: number,
  parentName = "",
) {
  const node = document.createElement("article");
  node.className = parentName ? "" : "border-b border-hairline px-4";
  node.dataset.commentId = item.id;
  const row = document.createElement("div");
  row.className = "flex gap-3";
  const rail = document.createElement("div");
  rail.className = "flex w-10 shrink-0 flex-col items-center";
  const name = commentDisplayName(item);
  const avatar = document.createElement("div");
  avatar.dataset.commentAvatar = "";
  avatar.className = "relative z-10 grid size-10 shrink-0 place-items-center rounded-full bg-fog text-[15px] font-bold text-ink";
  avatar.setAttribute("aria-hidden", "true");
  avatar.textContent = item.placeholder ? "" : commentInitial(name);
  const line = document.createElement("div");
  line.dataset.commentLine = "";
  line.className = "relative mt-1 w-0.5 flex-1 bg-hairline";
  line.hidden = true;
  const tip = document.createElement("div");
  tip.className = "absolute inset-x-0 top-full h-3 bg-hairline";
  line.append(tip);
  rail.append(avatar, line);
  const main = document.createElement("div");
  main.className = "min-w-0 flex-1 pb-3";
  const heading = document.createElement("div");
  heading.className = "flex min-w-0 items-center gap-1";
  const author = document.createElement("strong");
  author.className = "truncate font-bold text-foreground";
  author.textContent = name;
  heading.append(author);
  const account = item.placeholder ? "" : commentAccount(item.authorKind);
  if (account) {
    const kind = document.createElement("span");
    kind.dataset.commentAccount = "";
    kind.className = "truncate text-muted";
    kind.textContent = account;
    heading.append(kind);
  }
  const when = commentTimeLabel(item.createdAt);
  if (when) {
    const dot = document.createElement("span");
    dot.dataset.commentDot = "";
    dot.className = "text-muted";
    dot.setAttribute("aria-hidden", "true");
    dot.textContent = "·";
    const time = document.createElement("time");
    time.className = "shrink-0 text-muted";
    time.dateTime = item.createdAt;
    time.textContent = item.editedAt ? `${when} · edited` : when;
    if (name || account) heading.append(dot, time);
    else heading.append(time);
  }
  main.append(heading);
  if (parentName) {
    const relation = document.createElement("div");
    relation.className = "text-[13px] leading-4 text-muted";
    const label = document.createElement("span");
    label.textContent = "Replying to ";
    const target = document.createElement("span");
    target.className = "text-primary";
    target.textContent = parentName;
    relation.append(label, target);
    main.append(relation);
  }
  const body = document.createElement("div");
  body.dataset.commentBody = "";
  body.className = commentBodyClass;
  paintCommentBody(body, item.placeholder ? "This comment is unavailable." : item.body);
  main.append(body);
  const actions = document.createElement("div");
  actions.className = "-ml-2 mt-1 flex flex-wrap items-center";
  if (allowReplies && threadId) {
    const reply = commentIconButton("Reply", commentReplySvg, commentReplyClass);
    reply.addEventListener("click", () => replyTo(item.id));
    actions.append(reply);
  }
  if (item.hasReplies && threadId) {
    const replies = commentIconButton("Replies", commentThreadSvg, commentReplyClass);
    replies.addEventListener("click", async () => {
      const host = node.parentElement;
      if (!host || replies.disabled) return;
      const existing = [...node.children].find((child) => child instanceof HTMLElement && child.dataset.commentChildren === "");
      if (existing?.querySelector("[data-comment-id]")) {
        existing.remove();
        setCommentButtonLabel(replies, "Replies");
        replies.querySelector("svg")?.classList.remove("rotate-180");
        syncThreadLine(node);
        return;
      }
      existing?.remove();
      await openReplies(node, replies, audience, threadId, item.id, allowReplies, replyTo, show, appliedSerial);
    });
    actions.append(replies);
  }
  const actionsForViewer = visibleCommentActions(preview, item.actions);
  if (actionsForViewer?.edit && threadId) actions.append(editButton(item, audience, show));
  if (actionsForViewer?.delete && threadId) actions.append(deleteButton(item, audience, body, author, show));
  if (actions.childElementCount) main.append(actions);
  row.append(rail, main);
  node.append(row);
  return node;
}

function editButton(item: CommentItem, audience: Audience, show: (text: string) => void) {
  const button = commentIconButton("Edit", commentEditSvg, commentReplyClass);
  button.addEventListener("click", () => {
    if (button.dataset.editing === "1") return;
    const node = button.closest("[data-comment-id]");
    const current = node ? ownCommentPart(node, "[data-comment-body]") ?? ownCommentPart(node, "p") : null;
    if (!(current instanceof HTMLElement)) return;
    const body = current;
    button.dataset.editing = "1";
    const field = document.createElement("textarea");
    field.maxLength = 10000;
    field.className = "min-h-20 w-full resize-y rounded-2xl border border-hairline px-3 py-2 text-[15px] leading-5 text-foreground outline-none";
    field.value = item.body;
    const save = document.createElement("button");
    save.type = "button";
    save.className = "h-8 rounded-full bg-primary px-4 text-[13px] font-bold text-white hover:bg-primary/90 disabled:opacity-50";
    save.textContent = "Save";
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "h-8 rounded-full px-4 text-[13px] font-bold text-foreground hover:bg-surface";
    cancel.textContent = "Cancel";
    const editor = document.createElement("div");
    editor.className = "mt-2 grid gap-2";
    const bar = document.createElement("div");
    bar.className = "flex justify-end gap-2";
    bar.append(cancel, save);
    editor.append(field, bar);
    body.replaceWith(editor);
    const close = () => {
      restoreCommentBody(editor, body, body.textContent ?? "");
      delete button.dataset.editing;
    };
    cancel.addEventListener("click", close);
    save.addEventListener("click", async () => {
      if (save.disabled) return;
      save.disabled = true;
      try {
        const trimmed = field.value.trim();
        if (!trimmed) {
          show("Write a comment first.");
          return;
        }
        if (commentTextLength(trimmed) > 5000) {
          show("Invalid comment body.");
          return;
        }
        const saved = await requestComment(audience, "PATCH", "update", { commentId: item.id, body: field.value, expectedRevision: item.revision });
        if (saved.status === 401) {
          show("Sign in again before commenting.");
          return;
        }
        if (saved.status === 409 && /revision conflict/i.test(saved.message)) {
          show("This comment changed. Refresh and try again.");
          return;
        }
        if (!saved.ok || !saved.data) {
          show(saved.message || "Could not edit this comment.");
          return;
        }
        const updated = saved.data as CommentItem;
        item.revision = updated.revision;
        item.body = updated.body;
        item.placeholder = updated.placeholder;
        item.authorName = updated.placeholder ? "" : updated.authorName;
        item.authorKind = updated.placeholder ? "" : updated.authorKind;
        item.editedAt = updated.placeholder ? null : updated.editedAt;
        publishComment(item);
        settleCommentDraft(button.ownerDocument, item.id);
        const text = item.placeholder ? "This comment is unavailable." : item.body;
        restoreCommentBody(editor, body, text);
        syncVisibleComment(button.ownerDocument, item.id, { text, authorName: commentDisplayName(item), placeholder: item.placeholder, createdAt: item.createdAt, editedAt: item.editedAt });
        delete button.dataset.editing;
        show("");
      } catch {
        show("Could not edit this comment.");
      } finally {
        if (save.isConnected) save.disabled = false;
      }
    });
  });
  return button;
}

function deleteButton(item: CommentItem, audience: Audience, body: HTMLElement, author: HTMLElement, show: (text: string) => void) {
  const button = commentIconButton("Delete", commentDeleteSvg, commentDeleteClass);
  button.addEventListener("click", async () => {
    if (button.disabled) return;
    button.disabled = true;
    const list = button.closest("[data-comment-list]");
    if (list instanceof HTMLElement) beginCommentListRender(list);
    let saved: Awaited<ReturnType<typeof requestComment>>;
    try {
      saved = await requestComment(audience, "DELETE", "delete", { commentId: item.id, expectedRevision: item.revision });
    } catch {
      button.disabled = false;
      show("Could not delete this comment.");
      return;
    }
    if (saved.status === 401) {
      button.disabled = false;
      show("Sign in again before commenting.");
      return;
    }
    if (saved.status === 409 && /revision conflict/i.test(saved.message)) {
      button.disabled = false;
      show("This comment changed. Refresh and try again.");
      return;
    }
    if (!saved.ok) {
      button.disabled = false;
      show(saved.message || "Could not delete this comment.");
      return;
    }
    item.authorName = "";
    item.authorKind = "";
    item.body = "";
    item.placeholder = true;
    item.editedAt = null;
    if (saved.data && typeof (saved.data as CommentItem).revision === "number") item.revision = (saved.data as CommentItem).revision;
    publishComment(item);
    settleCommentDraft(button.ownerDocument, item.id);
    author.textContent = "";
    const owner = button.closest("[data-comment-id]");
    const avatar = owner ? [...owner.querySelectorAll("[data-comment-avatar]")].find((candidate) => candidate.closest("[data-comment-id]") === owner) : null;
    if (avatar) avatar.textContent = "";
    const account = owner ? [...owner.querySelectorAll("[data-comment-account]")].find((candidate) => candidate.closest("[data-comment-id]") === owner) : null;
    if (account) account.textContent = "";
    const node = button.closest("[data-comment-id]");
    const field = node ? ownCommentPart(node, "textarea") : null;
    const editor = field?.parentElement;
    if (editor instanceof HTMLElement) restoreCommentBody(editor, body, "This comment is unavailable.");
    else body.textContent = "This comment is unavailable.";
    syncVisibleComment(button.ownerDocument, item.id, { text: "This comment is unavailable.", authorName: "", placeholder: true, createdAt: item.createdAt, editedAt: null });
    show("");
  });
  return button;
}

async function challenge(anchor: HTMLElement, root: HTMLElement, operationId: string, show: (text: string) => void) {
  const result = await openSliderChallenge(root, { scene: "comment-create", operationId, anchor });
  if (result.outcome === "unavailable") show("Could not start the check.");
  return result;
}

const commentListPaint = new WeakMap<Element, { latest: number; applied: number }>();

function trackedCommentList(list: Element) {
  return list.closest("[data-comment-list]") ?? list;
}

function commentListState(list: HTMLElement) {
  const tracked = trackedCommentList(list);
  let state = commentListPaint.get(tracked);
  if (!state) {
    state = { latest: 0, applied: 0 };
    commentListPaint.set(tracked, state);
  }
  return state;
}

export function beginCommentListRender(list: HTMLElement) {
  const state = commentListState(list);
  state.latest += 1;
  const serial = state.latest;
  return {
    serial,
    canApply() {
      return state.latest === serial;
    },
    markApplied() {
      state.applied = serial;
    },
  };
}

export function commentListStillApplied(list: HTMLElement, serial: number) {
  return commentListState(list).applied === serial;
}

function publishComment(item: CommentItem) {
  const stored = shownComments.get(item.id);
  if (!stored || stored === item) return;
  stored.revision = item.revision;
  stored.body = item.body;
  stored.placeholder = item.placeholder;
  stored.authorName = item.authorName;
  stored.authorKind = item.authorKind;
  stored.editedAt = item.editedAt;
}

const commentDraftMemory = new WeakMap<Element, { id: string; value: string; ancestors: string[] }>();

export function commentDraftPath(list: ParentNode) {
  for (const field of list.querySelectorAll("textarea")) {
    const node = field.closest("[data-comment-id]");
    const id = node?.getAttribute("data-comment-id");
    if (!node || !id || !("value" in field) || typeof field.value !== "string") continue;
    const ancestors: string[] = [];
    let parent = node.parentElement?.closest("[data-comment-id]") ?? null;
    while (parent && list.contains(parent)) {
      const parentId = parent.getAttribute("data-comment-id");
      if (!parentId) break;
      ancestors.unshift(parentId);
      parent = parent.parentElement?.closest("[data-comment-id]") ?? null;
    }
    return { id, value: field.value, ancestors };
  }
  return undefined;
}

function forgetCommentDraft(list: Element, id: string) {
  const held = commentDraftMemory.get(trackedCommentList(list));
  if (held?.id === id) holdCommentDraft(list, undefined);
}

function settleCommentDraft(scope: ParentNode, id: string) {
  const lists = [...scope.querySelectorAll("[data-comment-list]")];
  const matched = lists.filter((list) => list.querySelector(`[data-comment-id="${id}"]`));
  const targets = matched.length ? matched : lists;
  for (const list of targets) {
    if (!(list instanceof HTMLElement)) continue;
    forgetCommentDraft(list, id);
    beginCommentListRender(list);
  }
}

function heldCommentDraft(list: Element) {
  return commentDraftPath(list) ?? commentDraftMemory.get(trackedCommentList(list));
}

function holdCommentDraft(list: Element, draft: { id: string; value: string; ancestors: string[] } | undefined) {
  const tracked = trackedCommentList(list);
  if (draft) commentDraftMemory.set(tracked, draft);
  else commentDraftMemory.delete(tracked);
}

async function openReplies(
  node: HTMLElement,
  replies: HTMLButtonElement,
  audience: Audience,
  threadId: string,
  parentId: string,
  allowReplies: boolean,
  replyTo: (id: string) => void,
  show: (text: string) => void,
  appliedSerial: number,
) {
  const nested = document.createElement("div");
  nested.dataset.commentChildren = "";
  node.append(nested);
  replies.disabled = true;
  const parent = shownComments.get(parentId);
  const parentName = parent ? commentDisplayName(parent) : "";
  const loaded = await appendPage(nested, audience, threadId, parentId, undefined, allowReplies, new Set(), replyTo, show, appliedSerial, parentName);
  if (!replies.isConnected) return null;
  replies.disabled = false;
  if (!loaded) {
    nested.remove();
    return null;
  }
  setCommentButtonLabel(replies, "Hide replies");
  replies.querySelector("svg")?.classList.add("rotate-180");
  syncThreadLine(node);
  syncThreadContainer(nested);
  return nested;
}

async function expandCommentDraft(
  list: ParentNode,
  draft: { id: string; ancestors: string[] },
  audience: Audience,
  threadId: string,
  allowReplies: boolean,
  replyTo: (id: string) => void,
  show: (text: string) => void,
  appliedSerial: number,
) {
  for (const ancestorId of draft.ancestors) {
    const node = [...list.querySelectorAll(`[data-comment-id="${ancestorId}"]`)].find((candidate) => candidate.getAttribute("data-comment-id") === ancestorId);
    if (!(node instanceof HTMLElement)) return;
    const replies = [...node.querySelectorAll("button")].find((button) => button.closest("[data-comment-id]") === node && (commentButtonLabel(button) === "Replies" || commentButtonLabel(button) === "Hide replies"));
    if (!(replies instanceof HTMLButtonElement)) return;
    if (commentButtonLabel(replies) === "Replies") {
      const opened = await openReplies(node, replies, audience, threadId, ancestorId, allowReplies, replyTo, show, appliedSerial);
      if (!opened) return;
    }
  }
}

export function takeOpenCommentDraft(list: ParentNode) {
  for (const field of list.querySelectorAll("textarea")) {
    const node = field.closest("[data-comment-id]");
    const id = node?.getAttribute("data-comment-id");
    if (!node || !id || !("value" in field) || typeof field.value !== "string") continue;
    return { id, value: field.value };
  }
  return undefined;
}

export function restoreOpenCommentDraft(list: ParentNode, draft: { id: string; value: string } | undefined) {
  if (!draft) return false;
  const node = [...list.querySelectorAll(`[data-comment-id="${draft.id}"]`)].find((candidate) => candidate.getAttribute("data-comment-id") === draft.id);
  if (!node) return false;
  const open = [...node.querySelectorAll("textarea")].find((field) => field.closest("[data-comment-id]") === node);
  if (open && "value" in open) {
    open.value = draft.value;
    return true;
  }
  const edit = [...node.querySelectorAll("button")].find((button) => button.closest("[data-comment-id]") === node && commentButtonLabel(button) === "Edit");
  if (!edit) return false;
  edit.click();
  const field = [...node.querySelectorAll("textarea")].find((candidate) => candidate.closest("[data-comment-id]") === node);
  if (!field || !("value" in field)) return false;
  field.value = draft.value;
  return true;
}

export function syncVisibleComment(root: ParentNode, id: string, visible: { text: string; authorName: string; placeholder: boolean; createdAt?: string; editedAt?: string | null }) {
  const nodes = root.querySelectorAll(`[data-comment-id="${id}"]`);
  if (!nodes.length) return false;
  for (const node of nodes) {
    const author = ownCommentPart(node, "strong");
    if (author) author.textContent = visible.placeholder ? "" : visible.authorName;
    if (visible.placeholder) {
      const avatar = ownCommentPart(node, "[data-comment-avatar]");
      if (avatar) avatar.textContent = "";
      ownCommentPart(node, "[data-comment-account]")?.remove();
      ownCommentPart(node, "[data-comment-dot]")?.remove();
    }
    if (visible.createdAt) paintCommentTime(node, visible.createdAt, visible.editedAt);
    const field = ownCommentPart(node, "textarea");
    const editor = field?.parentElement;
    const editorHost = editor?.parentElement;
    if (editor && editorHost && node.contains(editor) && editorHost.closest("[data-comment-id]") === node) {
      const paragraph = node.ownerDocument.createElement(commentHtml(visible.text) ? "div" : "p");
      if (paragraph.tagName === "DIV") paragraph.dataset.commentBody = "";
      paragraph.className = commentBodyClass;
      paintCommentBody(paragraph, visible.text);
      editor.replaceWith(paragraph);
    } else {
      const paragraph = ownCommentPart(node, "[data-comment-body]") ?? ownCommentPart(node, "p");
      if (paragraph) paintCommentBody(paragraph as HTMLElement, visible.text);
    }
    const edit = [...node.querySelectorAll("button")].find((button) => button.closest("[data-comment-id]") === node && commentButtonLabel(button) === "Edit");
    if (edit) delete edit.dataset.editing;
    if (!visible.placeholder) continue;
    for (const button of node.querySelectorAll("button")) {
      if (button.closest("[data-comment-id]") !== node) continue;
      if (commentButtonLabel(button) === "Edit" || commentButtonLabel(button) === "Delete") button.remove();
    }
  }
  return true;
}

function ownCommentPart(node: Element, selector: string) {
  for (const candidate of node.querySelectorAll(selector)) {
    if (candidate.closest("[data-comment-id]") === node) return candidate;
  }
  return null;
}

export function restoreCommentBody(editor: HTMLElement, body: HTMLElement, text: string) {
  paintCommentBody(body, text);
  if (editor.isConnected) editor.replaceWith(body);
}

const commentHtmlTags = new Set(["p", "br", "strong", "em", "b", "i", "u", "s", "a", "ul", "ol", "li", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "code", "pre", "span", "mark", "hr"]);

function commentHtml(value: string) {
  const body = value.trim();
  if (!/^<(p|h[1-6]|ul|ol|blockquote|pre|hr)\b/i.test(body)) return false;
  if (/<\s*\/?\s*(script|iframe|object|embed|style)\b/i.test(body) || /\son[a-z]+\s*=/i.test(body) || /javascript:/i.test(body)) return false;
  const tags = body.match(/<\/?\s*[a-z][a-z0-9]*/gi) ?? [];
  return tags.length > 0 && tags.every((tag) => commentHtmlTags.has(tag.replace(/<\/?\s*/, "").toLowerCase()));
}

function paintCommentBody(element: HTMLElement, text: string) {
  if (!commentHtml(text)) {
    element.textContent = text;
    return;
  }
  const Parser = element.ownerDocument.defaultView?.DOMParser;
  const host = element.tagName === "P" ? commentBodyHost(element) : element;
  if (!Parser) {
    host.textContent = text;
    return;
  }
  host.dataset.commentBody = "";
  host.replaceChildren();
  const parsed = new Parser().parseFromString(text, "text/html");
  const fragment = host.ownerDocument.createDocumentFragment();
  for (const child of [...parsed.body.childNodes]) {
    const clean = cleanCommentNode(child, host.ownerDocument);
    if (clean) fragment.append(clean);
  }
  host.append(fragment);
}

function commentBodyHost(element: HTMLElement) {
  const next = element.ownerDocument.createElement("div");
  next.className = element.className;
  next.dataset.commentBody = "";
  element.replaceWith(next);
  return next;
}

function safeCommentHref(href: string) {
  if (!href || /[\u0000-\u0020\u007f\\]/.test(href)) return false;
  if (/^https?:\/\//i.test(href) || /^mailto:/i.test(href)) return true;
  return href.startsWith("/") && !href.startsWith("//");
}

function cleanCommentNode(node: Node, document: Document): Node | null {
  if (node.nodeType === 3) return document.createTextNode(node.textContent ?? "");
  if (node.nodeType !== 1) return null;
  const source = node as Element;
  const tag = source.tagName.toLowerCase();
  if (!commentHtmlTags.has(tag)) {
    const fragment = document.createDocumentFragment();
    for (const child of [...source.childNodes]) {
      const clean = cleanCommentNode(child, document);
      if (clean) fragment.append(clean);
    }
    return fragment;
  }
  const next = document.createElement(tag);
  if (tag === "a") {
    const href = source.getAttribute("href") ?? "";
    if (safeCommentHref(href)) {
      next.setAttribute("href", href);
      if (source.getAttribute("target") === "_blank") {
        next.setAttribute("target", "_blank");
        next.setAttribute("rel", "noopener noreferrer");
      }
    }
  }
  for (const child of [...source.childNodes]) {
    const clean = cleanCommentNode(child, document);
    if (clean) next.append(clean);
  }
  return next;
}

const commentBodyClass = "mt-0.5 whitespace-pre-wrap break-words text-[15px] leading-5 text-foreground";
const commentReplyClass = "flex size-9 items-center justify-center rounded-full text-muted hover:bg-primary/10 hover:text-primary";
const commentDeleteClass = "flex size-9 items-center justify-center rounded-full text-muted hover:bg-surface hover:text-foreground";
const commentReplySvg = commentIcon('<path d="M2.992 16.342a2 2 0 0 1 .094 1.167l-1.065 3.29a1 1 0 0 0 1.236 1.168l3.413-.998a2 2 0 0 1 1.099.092 10 10 0 1 0-4.777-4.719"/>');
const commentThreadSvg = commentIcon('<path d="m6 9 6 6 6-6"/>', "transition-transform");
const commentEditSvg = commentIcon('<path d="M13 21h8"/><path d="m15 5 4 4"/><path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/>');
const commentDeleteSvg = commentIcon('<path d="M10 11v6"/><path d="M14 11v6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M3 6h18"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>');

function commentIcon(body: string, className = "") {
  return `<svg viewBox="0 0 24 24" width="18" height="18" class="${className}" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${body}</g></svg>`;
}

function commentIconButton(label: string, svg: string, className: string) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = className;
  button.innerHTML = svg;
  const text = document.createElement("span");
  text.dataset.commentLabel = label;
  text.className = "sr-only";
  text.textContent = label;
  button.append(text);
  return button;
}

function commentButtonLabel(button: Element) {
  const node = [...button.querySelectorAll("[data-comment-label]")].find((candidate) => candidate.parentElement === button);
  if (node) return node.textContent ?? "";
  return button.textContent ?? "";
}

function setCommentButtonLabel(button: HTMLButtonElement, label: string) {
  const node = [...button.querySelectorAll("[data-comment-label]")].find((candidate) => candidate.parentElement === button);
  if (node instanceof HTMLElement) {
    node.dataset.commentLabel = label;
    node.textContent = label;
    return;
  }
  button.textContent = label;
}

function commentThreadLine(article: Element) {
  for (const line of article.querySelectorAll("[data-comment-line]")) {
    if (line.closest("[data-comment-id]") === article && line instanceof HTMLElement) return line;
  }
  return null;
}

function syncThreadLine(article: HTMLElement) {
  const line = commentThreadLine(article);
  if (!line) return;
  const nested = [...article.children].find((child) => child instanceof HTMLElement && child.hasAttribute("data-comment-children"));
  const open = nested instanceof HTMLElement && nested.childElementCount > 0;
  const container = article.parentElement;
  const inThread = container?.hasAttribute("data-comment-children") === true;
  let followed = false;
  if (inThread && container) {
    const items = [...container.children].filter((child) => child instanceof HTMLElement && child.dataset.commentId);
    followed = items.at(-1) !== article;
  }
  line.hidden = !(open || followed);
}

function syncThreadContainer(container: ParentNode) {
  for (const child of container.children) {
    if (child instanceof HTMLElement && child.dataset.commentId) syncThreadLine(child);
  }
}

function commentInitial(name: string) {
  const trimmed = name.trim();
  if (!trimmed) return "";
  return ([...trimmed][0] ?? "").toUpperCase();
}

function commentAccount(kind: string | undefined) {
  const account = kind?.trim() ?? "";
  if (account === "anonymous" || account === "guest") return "@visitor";
  if (account === "member") return "@user";
  if (!account) return "";
  return `@${account}`;
}

function commentDisplayName(item: CommentItem) {
  if (item.placeholder) return "";
  if (item.authorKind === "anonymous" || (item.authorKind === "guest" && (!item.authorName || item.authorName === "Guest"))) return "Visitor";
  return item.authorName || (item.authorKind === "member" ? "User" : "Visitor");
}

function commentTimeLabel(iso: string | undefined) {
  if (!iso) return "";
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return "";
  const delta = Date.now() - time;
  if (delta < 0 || delta >= 7 * 86_400_000) {
    const options: Intl.DateTimeFormatOptions = { month: "short", day: "numeric" };
    if (new Date(time).getFullYear() !== new Date().getFullYear()) options.year = "numeric";
    return new Intl.DateTimeFormat(undefined, options).format(time);
  }
  if (delta < 60_000) return "now";
  if (delta < 3_600_000) return `${Math.floor(delta / 60_000)}m`;
  if (delta < 86_400_000) return `${Math.floor(delta / 3_600_000)}h`;
  return `${Math.floor(delta / 86_400_000)}d`;
}

function paintCommentTime(node: Element, createdAt: string, editedAt: string | null | undefined) {
  const time = ownCommentPart(node, "time");
  const view = time?.ownerDocument.defaultView;
  if (!time || !view || !(time instanceof view.HTMLElement)) return;
  const when = commentTimeLabel(createdAt);
  if (!when) return;
  time.setAttribute("datetime", createdAt);
  time.textContent = editedAt ? `${when} · edited` : when;
}
