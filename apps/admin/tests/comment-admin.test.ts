import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  commentAuthorKind,
  commentItemState,
  commentMark,
  commentPreviewText,
  commentReplyLabel,
  commentRootListInput,
  commentTargetFromAssociation,
  isCommentSettingsConflict,
} from "@admin/features/comment/lib/comment-admin.ts";

describe("comment admin inputs", () => {
  it("maps a site or module entry onto the comment target", () => {
    const entry = { id: "entry-1", reference: "module.article" };
    assert.deepEqual(commentTargetFromAssociation({ association: "all", entry: null }), {
      targetType: "",
      targetId: "",
    });
    assert.deepEqual(commentTargetFromAssociation({ association: "site", entry }), {
      targetType: "cms.site",
      targetId: "site",
    });
    assert.deepEqual(commentTargetFromAssociation({ association: "entry", entry }), {
      targetType: "cms.entry",
      targetId: "entry-1",
    });
    assert.equal(commentTargetFromAssociation({ association: "entry", entry: null }), undefined);
    assert.equal(commentTargetFromAssociation({
      association: "entry",
      entry: { id: "entry-1", reference: "module." },
    }), undefined);
    assert.equal(commentTargetFromAssociation({
      association: "entry",
      entry: { id: "x".repeat(129), reference: "module.article" },
    }), undefined);
  });

  it("lists root comments with state, author, and mark", () => {
    const entryId = "11111111-1111-4111-8111-111111111111";
    assert.equal(commentItemState(" hidden "), "hidden");
    assert.equal(commentItemState("nope"), "");
    assert.equal(commentAuthorKind("guest"), "guest");
    assert.equal(commentAuthorKind("bot"), "");
    assert.equal(commentMark(" useful "), "useful");
    assert.equal(commentMark("spam"), "spam");
    assert.equal(commentMark("none"), "");
    assert.deepEqual(commentRootListInput({
      targetType: "",
      targetId: "",
      authorKind: "all",
      state: "all",
      mark: "all",
      page: 1,
    }), {
      ok: true,
      input: { page: 1, pageSize: 20, roots: "1" },
    });
    assert.deepEqual(commentRootListInput({
      targetType: " cms.entry ",
      targetId: ` ${entryId} `,
      authorKind: "member",
      state: "deleted",
      mark: "spam",
      page: 3,
      pageSize: 50,
    }), {
      ok: true,
      input: {
        page: 3,
        pageSize: 50,
        roots: "1",
        targetType: "cms.entry",
        targetId: entryId,
        authorKind: "member",
        state: "deleted",
        mark: "spam",
      },
    });
    assert.equal(commentRootListInput({
      targetType: "cms.entry",
      targetId: "",
      authorKind: "",
      state: "",
      mark: "",
      page: 1,
    }).ok, false);
    const adminAuthor = commentRootListInput({
      targetType: "",
      targetId: "",
      authorKind: "admin",
      state: "all",
      mark: "all",
      page: 2,
    });
    assert.equal(adminAuthor.ok, true);
    if (adminAuthor.ok) assert.equal(adminAuthor.input.authorKind, "admin");
    assert.equal(commentPreviewText("<p>A &amp; B</p>"), "A & B");
    assert.equal(commentPreviewText("<p>Desk note</p>"), "Desk note");
    assert.equal(commentPreviewText("  "), "");
    assert.equal(commentRootListInput({
      targetType: "",
      targetId: "",
      authorKind: "bot",
      state: "",
      mark: "",
      page: 1,
    }).ok, false);
    assert.equal(commentRootListInput({
      targetType: "",
      targetId: "",
      authorKind: "",
      state: "closed",
      mark: "",
      page: 1,
    }).ok, false);
    assert.equal(commentRootListInput({
      targetType: "",
      targetId: "",
      authorKind: "",
      state: "",
      mark: "none",
      page: 1,
    }).ok, false);
  });

  it("formats a reply as the author answering the parent", () => {
    assert.equal(commentReplyLabel("Ada", null), "@Ada");
    assert.equal(commentReplyLabel("Ada", "Bo"), "@Ada replied to @Bo");
    assert.equal(commentReplyLabel("  ", "Bo"), "@Removed replied to @Bo");
    assert.equal(commentReplyLabel("Ada", "  "), "@Ada replied to @Removed");
  });

  it("treats a settings version conflict as a refresh, and leaves other conflicts alone", () => {
    assert.equal(isCommentSettingsConflict({ status: 409, message: "Comment settings version conflict" }), true);
    assert.equal(isCommentSettingsConflict({ status: 409, message: "Comment revision conflict" }), false);
    assert.equal(isCommentSettingsConflict({ status: 400, message: "Comment settings version conflict" }), false);
    assert.equal(isCommentSettingsConflict(new Error("Comment settings version conflict")), false);
  });
});
