import { installEntityFixture } from "./cms-entity-fixture.ts";
import assert from "node:assert/strict";
import { readdir, readFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { createSqliteDatabase, loadSqliteConstructor } from "@platform/database/sqlite.ts";
import type { Cache } from "@platform/cache/contracts.ts";
import { createConfigService } from "@service/common/config/service.ts";
import { configTables } from "@service/common/config/tables.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import { readCommentPublicTarget } from "@service/features/cms/comment-target.ts";
import { createCmsEntryService } from "@service/features/cms/entry/service.ts";
import { createCmsModuleService } from "@service/features/cms/module/service.ts";
import { cmsTables } from "@service/features/cms/tables.ts";
import { createCmsSiteService } from "@service/features/cms/site/service.ts";
import { commentTables } from "@service/features/comment/tables.ts";
import { translateSqliteSubsetSqlForMysql } from "@platform/database/mysql-subset-sql.ts";
import { translateSqliteScript } from "@platform/database/postgres-subset-sql.ts";
import {
  CommentConflictError,
  CommentForbiddenError,
  CommentRateLimitError,
  CommentUnavailableError,
  CommentValidationError,
} from "@service/features/comment/errors.ts";
import {
  createAdminComment,
  createComment,
  createCommentThread,
  deleteComment,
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
  type CommentDeps,
} from "@service/features/comment/service.ts";
import { readCommentActivity } from "@service/features/comment/report.ts";
import { registerCommentTarget } from "@service/features/comment/targets.ts";
import { commentValidator } from "@service/features/comment/validator.ts";
import { readCommentAdminTarget } from "@service/features/cms/comment-target.ts";
import { JSDOM } from "jsdom";
import { beginCommentListRender, commentDraftPath, commentListStillApplied, mountComment, restoreCommentBody, restoreOpenCommentDraft, syncVisibleComment, takeOpenCommentDraft } from "@platform/theme/comment/comment.client.ts";
import { anonymousPostStep, anonymousRequestAfterChallenge, commentComposerNotice, commentCreateRetry, commentPostingAudience, offerGuestSession, preferCommentItem, visibleCommentActions } from "@platform/theme/comment/session.ts";

describe("comment threads", () => {
  it("keeps private entries closed, pages comments, and stores a deep reply chain", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-comment-"));
    const Sqlite = await loadSqliteConstructor();
    const database = createSqliteDatabase(join(directory, "comment.sqlite"), Sqlite);
    database.execute(renderSqlSchema([...configTables, ...cmsTables, ...commentTables]));
    const cache = memoryCache();
    const config = createConfigService({ database, cache });
    const deps: CommentDeps = { database, config, cache, source: "203.0.113.8", consumeTicket: async () => {} };
    try {
      await createCmsSiteService(database).create({ defaultLocale: "en", supportedLocales: ["en"], defaultCurrency: "usd" });
      const modules = createCmsModuleService(database);
      const entries = createCmsEntryService(database);
      const posts = await modules.create("site", { key: "posts", name: "Posts", type: "page", routePrefix: "/posts", defaultTemplateKey: "posts.default" });
      await installEntityFixture(database, posts.id, { key: posts.key });
      const post = await entries.create(posts.id, { page: { routeKey: "/hello", templateKey: "posts.default" } });
      const products = await modules.create("site", { key: "products", name: "Products", type: "model", visibility: "public" });
      await installEntityFixture(database, products.id, { key: products.key });
      const product = await entries.create(products.id, {});
      const secrets = await modules.create("site", { key: "secrets", name: "Secrets", type: "model", visibility: "private" });
      await installEntityFixture(database, secrets.id, { key: secrets.key });
      const secret = await entries.create(secrets.id, {});

      assert.equal((await readCommentPublicTarget(database, config, "cms.entry", post.id)).available, true);
      assert.equal((await readCommentPublicTarget(database, config, "cms.entry", product.id)).available, true);
      assert.equal((await readCommentPublicTarget(database, config, "cms.entry", secret.id)).available, false);
      assert.equal((await readCommentPublicTarget(database, config, "cms.site", "site")).available, true);
      assert.equal((await readCommentPublicTarget(database, config, "cms.entry", crypto.randomUUID())).available, false);

      await entries.update(post.id, { status: "inactive", expectedRevision: 1 });
      assert.equal((await readCommentPublicTarget(database, config, "cms.entry", post.id)).available, false);
      await entries.update(post.id, { status: "active", expectedRevision: 2 });

      const fixtureId = product.id;
      registerCommentTarget({
        targetType: "fixture",
        async readPublic() { return { available: true, title: "Fixture", href: null }; },
        async readAdmin() { return { available: true, title: "Fixture", href: null, reason: null, moduleKey: null }; },
      });
      await writeCommentConfig(deps, {
        scope: "global",
        value: {
          policy: { enabled: true, allowedAuthors: ["member", "anonymous"], allowReplies: true, allowAuthorEdit: true, allowAuthorDelete: true },
          quota: { windowSeconds: 120, anonymousLimit: 10, accountLimit: 30 },
        },
      });
      const entryThread = await createCommentThread(deps, "cms.entry", post.id);
      const fixtureThread = await createCommentThread(deps, "fixture", fixtureId);
      const sameIdThread = await createCommentThread(deps, "fixture", post.id);
      assert.notEqual(entryThread.id, fixtureThread.id);
      assert.notEqual(sameIdThread.id, entryThread.id);
      assert.equal(sameIdThread.targetId, post.id);
      await assert.rejects(() => createCommentThread(deps, "cms.entry", post.id), CommentConflictError);
      const raced = await Promise.allSettled([
        createCommentThread(deps, "cms.entry", product.id),
        createCommentThread(deps, "cms.entry", product.id),
      ]);
      assert.equal(raced.filter((result) => result.status === "fulfilled").length, 1);
      const racedFailure = raced.find((result) => result.status === "rejected");
      assert.equal(racedFailure?.status, "rejected");
      if (racedFailure?.status === "rejected") assert.ok(racedFailure.reason instanceof CommentConflictError);
      await assert.rejects(() => createCommentThread(deps, "cms.entry", crypto.randomUUID()), CommentValidationError);
      const secretThread = await createCommentThread(deps, "cms.entry", secret.id);
      await assert.rejects(() => listPublicComments(deps, { threadId: secretThread.id, parentId: null, limit: 20 }), CommentUnavailableError);

      const opened = await readPublicCommentThread(deps, "cms.entry", post.id, member());
      assert.equal(opened.thread?.id, entryThread.id);
      assert.equal(opened.policy.canCreate, true);
      const anonymous = { kind: "anonymous" as const, accountId: null, name: null };
      assert.equal((await readPublicCommentThread(deps, "cms.entry", post.id, anonymous)).policy.canCreate, true);
      await assert.rejects(() => readPublicCommentThread(deps, "cms.entry", secret.id), CommentUnavailableError);

      const memberActor = member();
      const top = await createComment(deps, { actor: memberActor, threadId: entryThread.id, parentId: null, body: "  Hello  ", requestId: crypto.randomUUID() });
      assert.equal(top.body, "Hello");
      assert.equal(top.authorName, "Ada");
      const replayId = crypto.randomUUID();
      const first = await createComment(deps, { actor: memberActor, threadId: entryThread.id, parentId: top.id, body: "Reply", requestId: replayId });
      const replay = await createComment(deps, { actor: memberActor, threadId: entryThread.id, parentId: top.id, body: "Reply", requestId: replayId });
      assert.equal(replay.id, first.id);
      await assert.rejects(
        () => createComment(deps, { actor: memberActor, threadId: entryThread.id, parentId: top.id, body: "Other", requestId: replayId }),
        CommentConflictError,
      );
      await assert.rejects(
        () => createComment(deps, { actor: memberActor, threadId: fixtureThread.id, parentId: top.id, body: "Cross", requestId: crypto.randomUUID() }),
        CommentValidationError,
      );

      const page = await listPublicComments(deps, { threadId: entryThread.id, parentId: null, limit: 20, actor: memberActor });
      assert.equal(page.items.length, 1);
      assert.equal(page.items[0]?.hasReplies, true);
      const replies = await listPublicComments(deps, { threadId: entryThread.id, parentId: top.id, limit: 20, actor: memberActor });
      assert.equal(replies.items[0]?.actions?.edit, true);
      await assert.rejects(
        () => listPublicComments(deps, { threadId: entryThread.id, parentId: top.id, cursor: "not-a-cursor", limit: 20 }),
        CommentValidationError,
      );

      const edited = await updateComment(deps, { actor: memberActor, commentId: first.id, body: "Edited", expectedRevision: first.revision });
      assert.equal(edited.body, "Edited");
      await assert.rejects(
        () => updateComment(deps, { actor: { kind: "member", accountId: crypto.randomUUID(), name: "Eve" }, commentId: first.id, body: "Stolen", expectedRevision: edited.revision }),
        CommentForbiddenError,
      );
      const removed = await deleteComment(deps, { actor: memberActor, commentId: first.id, expectedRevision: edited.revision });
      assert.equal(removed.placeholder, true);
      assert.equal(removed.body, "");
      await assert.rejects(
        () => deleteComment(deps, { actor: memberActor, commentId: first.id, expectedRevision: removed.revision }),
        (error: unknown) => error instanceof CommentForbiddenError && error.message === "Comment text is already deleted",
      );

      await writeCommentConfig(deps, { scope: "type", targetType: "cms.entry", value: { allowReplies: false } });
      await assert.rejects(
        () => createComment(deps, { actor: memberActor, threadId: entryThread.id, parentId: top.id, body: "Nope", requestId: crypto.randomUUID() }),
        CommentForbiddenError,
      );
      const another = await createComment(deps, { actor: memberActor, threadId: entryThread.id, parentId: null, body: "Top still works", requestId: crypto.randomUUID() });
      assert.equal(another.body, "Top still works");
      const firstPage = await listPublicComments(deps, { threadId: entryThread.id, parentId: null, limit: 1, actor: memberActor });
      assert.equal(firstPage.items.length, 1);
      assert.equal(typeof firstPage.nextCursor, "string");
      const secondPage = await listPublicComments(deps, { threadId: entryThread.id, parentId: null, cursor: firstPage.nextCursor ?? undefined, limit: 1, actor: memberActor });
      assert.equal(secondPage.items.some((item) => item.id === firstPage.items[0]?.id), false);
      const foreignCursor = btoa(`${fixtureThread.id}||2000-01-01T00:00:00.000Z|${crypto.randomUUID()}`).replaceAll("=", "");
      await assert.rejects(
        () => listPublicComments(deps, { threadId: entryThread.id, parentId: null, cursor: foreignCursor, limit: 20 }),
        CommentValidationError,
      );

      await writeCommentConfig(deps, { scope: "global", value: { policy: { enabled: false, allowedAuthors: ["member"], allowReplies: true, allowAuthorEdit: true, allowAuthorDelete: true }, quota: { windowSeconds: 120, anonymousLimit: 10, accountLimit: 30 } } });
      assert.equal((await readPublicCommentThread(deps, "cms.entry", post.id, { kind: "anonymous", accountId: null, name: null })).policy.canCreate, false);
      const closed = await listPublicComments(deps, { threadId: entryThread.id, parentId: null, limit: 20, actor: memberActor });
      assert.equal(closed.items.length, 2);
      await assert.rejects(
        () => createComment(deps, { actor: memberActor, threadId: entryThread.id, parentId: null, body: "Closed", requestId: crypto.randomUUID() }),
        CommentForbiddenError,
      );
      await assert.rejects(
        () => updateComment(deps, { actor: memberActor, commentId: top.id, body: "Closed edit", expectedRevision: top.revision }),
        CommentForbiddenError,
      );
      const removedWhileClosed = await deleteComment(deps, { actor: memberActor, commentId: top.id, expectedRevision: top.revision });
      assert.equal(removedWhileClosed.placeholder, true);
      assert.equal(removedWhileClosed.body, "");

      await updateCommentThread(deps, entryThread.id, "hidden", entryThread.revision);
      await assert.rejects(() => listPublicComments(deps, { threadId: entryThread.id, parentId: null, limit: 20 }), CommentUnavailableError);
      await assert.rejects(
        () => deleteComment(deps, { actor: memberActor, commentId: another.id, expectedRevision: another.revision }),
        CommentUnavailableError,
      );

      const root = crypto.randomUUID();
      const now = new Date().toISOString();
      await database.prepare(
        "insert into comment_items (id,thread_id,parent_id,author_kind,author_id,author_name,body,state,revision,request_id,request_fingerprint,edited_at,created_at,updated_at) values (?,?,?,?,?,?,?,'visible',1,?,? ,null,?,?)",
      ).bind(root, fixtureThread.id, null, "member", memberActor.accountId, "Ada", "root", crypto.randomUUID(), "a".repeat(64), now, now).run();
      let parent = root;
      for (let depth = 0; depth < 1000; depth += 1) {
        const id = crypto.randomUUID();
        await database.prepare(
          "insert into comment_items (id,thread_id,parent_id,author_kind,author_id,author_name,body,state,revision,request_id,request_fingerprint,edited_at,created_at,updated_at) values (?,?,?,?,?,?,?,'visible',1,?,?,null,?,?)",
        ).bind(id, fixtureThread.id, parent, "member", memberActor.accountId, "Ada", `d${depth}`, crypto.randomUUID(), "b".repeat(64), now, now).run();
        parent = id;
      }
      const deep = await listPublicComments(deps, { threadId: fixtureThread.id, parentId: parent, limit: 20 });
      assert.equal(deep.items.length, 0);
      const leafParent = await database.prepare("select parent_id from comment_items where id=?").bind(parent).first<{ parent_id: string }>();
      const leaf = await listPublicComments(deps, { threadId: fixtureThread.id, parentId: leafParent?.parent_id ?? null, limit: 20 });
      assert.equal(leaf.items.some((item) => item.id === parent), true);
      await assert.rejects(
        () => database.prepare(
          "insert into comment_items (id,thread_id,parent_id,author_kind,author_id,author_name,body,state,revision,request_id,request_fingerprint,edited_at,created_at,updated_at) values (?,?,?,?,?,?,?,'visible',1,?,?,null,?,?)",
        ).bind(crypto.randomUUID(), entryThread.id, root, "member", memberActor.accountId, "Ada", "cross", crypto.randomUUID(), "c".repeat(64), now, now).run(),
        /foreign key/i,
      );

      const names = await readdir("packages/service/features/comment");
      const source = (await Promise.all(names.filter((name) => name.endsWith(".ts")).map((name) => readFile(join("packages/service/features/comment", name), "utf8")))).join("\n");
      for (const table of ["cms_site_", "guest_accounts", "member_accounts", "challenge_slider", "config_records"]) {
        assert.equal(source.includes(table), false, table);
      }
    } finally {
      database.close();
      await rm(directory, { recursive: true, force: true });
    }
  });
});

  it("keeps inherited policy, quotas, and hidden text behind the public projection", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-comment-rules-"));
    const Sqlite = await loadSqliteConstructor();
    const database = createSqliteDatabase(join(directory, "comment.sqlite"), Sqlite);
    database.execute(renderSqlSchema([...configTables, ...cmsTables, ...commentTables]));
    const cache = memoryCache();
    const config = createConfigService({ database, cache });
    let tickets = 0;
    const deps: CommentDeps = { database, config, cache, source: "203.0.113.9", consumeTicket: async () => { tickets += 1; } };
    try {
      const site = await createCmsSiteService(database).create({ defaultLocale: "en", supportedLocales: ["en"], defaultCurrency: "usd" });
      const modules = createCmsModuleService(database);
      const entries = createCmsEntryService(database);
      const posts = await modules.create("site", { key: "posts", name: "Posts", type: "page", routePrefix: "/posts", defaultTemplateKey: "posts.default" });
      await installEntityFixture(database, posts.id, { key: posts.key });
      const post = await entries.create(posts.id, { page: { routeKey: "/hello", templateKey: "posts.default" } });
      const secrets = await modules.create("site", { key: "secrets", name: "Secrets", type: "model", visibility: "private" });
      await installEntityFixture(database, secrets.id, { key: secrets.key });
      const secret = await entries.create(secrets.id, {});
      const secretAdmin = await readCommentAdminTarget(database, config, "cms.entry", secret.id);
      assert.equal(secretAdmin.reason, "private");
      assert.equal(secretAdmin.moduleKey, "secrets");
      assert.equal("title" in await readCommentPublicTarget(database, config, "cms.entry", secret.id), false);

      const page = await database.prepare("select page_id from cms_entry_posts where id=?").bind(post.id).first<{ page_id: string }>();
      await database.prepare("update cms_pages set status='inactive' where id=?").bind(page?.page_id).run();
      const inactivePage = await readCommentAdminTarget(database, config, "cms.entry", post.id);
      assert.equal(inactivePage.reason, "inactive-page");
      assert.equal(inactivePage.moduleKey, "posts");
      assert.equal((await readCommentPublicTarget(database, config, "cms.entry", post.id)).available, false);
      await database.prepare("update cms_pages set status='active' where id=?").bind(page?.page_id).run();

      await createCmsSiteService(database).update(site.id, { expectedRevision: site.revision, status: "inactive" });
      await clearCache(cache);
      assert.equal((await readCommentAdminTarget(database, config, "cms.site", "site")).reason, "inactive-site");
      assert.equal((await readCommentPublicTarget(database, config, "cms.entry", post.id)).available, false);
      const reopened = await createCmsSiteService(database).update(site.id, { expectedRevision: site.revision + 1, status: "active" });
      assert.ok(reopened);
      assert.equal(reopened.status, "active");
      await clearCache(cache);

      await assert.rejects(() => createCommentThread(deps, "order", post.id), CommentValidationError);
      const entryThread = await createCommentThread(deps, "cms.entry", post.id);
      const siteThread = await createCommentThread(deps, "cms.site", "site");
      assert.notEqual(entryThread.id, siteThread.id);
      const firstWrite = await writeCommentConfig(deps, {
        scope: "global",
        value: fullSettings(["member", "anonymous", "guest"]),
      });
      const extra = await entries.create(posts.id, { page: { routeKey: "/extra", templateKey: "posts.default" } });
      const spawned = await readPublicCommentThread(deps, "cms.entry", extra.id, member());
      assert.equal(typeof spawned.thread?.id, "string");
      const spawnedAgain = await readPublicCommentThread(deps, "cms.entry", extra.id, member());
      assert.equal(spawnedAgain.thread?.id, spawned.thread?.id);
      await updateCommentThread(deps, spawned.thread?.id ?? "", "hidden", 1);
      const hiddenRead = await readPublicCommentThread(deps, "cms.entry", extra.id, member());
      assert.equal(hiddenRead.thread, null);
      const stillHidden = await readPublicCommentThread(deps, "cms.entry", extra.id, member());
      assert.equal(stillHidden.thread, null);
      const secondWrite = await writeCommentConfig(deps, {
        scope: "global",
        value: fullSettings(["member", "anonymous", "guest"]),
        expectedVersion: firstWrite.version,
      });
      await assert.rejects(
        () => writeCommentConfig(deps, { scope: "global", value: fullSettings(["member"]), expectedVersion: firstWrite.version }),
        CommentConflictError,
      );
      assert.equal(secondWrite.version > firstWrite.version, true);
      const emptyAuthors = await writeCommentConfig(deps, { scope: "type", targetType: "cms.entry", value: { allowedAuthors: [] } });
      const closedAuthors = await readCommentSettingsView(deps, "cms.entry", entryThread.id);
      assert.deepEqual(closedAuthors.policy.allowedAuthors, []);
      await assert.rejects(
        () => createComment(deps, { actor: member(), threadId: entryThread.id, parentId: null, body: "Nope", requestId: crypto.randomUUID() }),
        CommentForbiddenError,
      );
      await deleteCommentConfig(deps, { scope: "type", targetType: "cms.entry", expectedVersion: emptyAuthors.version });
      const inherited = await readCommentSettingsView(deps, "cms.entry", entryThread.id);
      assert.equal(inherited.policy.allowedAuthors.includes("member"), true);
      assert.equal(inherited.type?.version ?? null, null);
      await writeCommentConfig(deps, { scope: "type", targetType: "cms.entry", value: { allowedAuthors: ["guest"] } });
      await assert.rejects(
        () => createComment(deps, { actor: member(), threadId: entryThread.id, parentId: null, body: "Member", requestId: crypto.randomUUID() }),
        CommentForbiddenError,
      );
      const guestActor = { kind: "guest" as const, accountId: "22222222-2222-4222-8222-222222222222", name: "" };
      const guestRequest = crypto.randomUUID();
      const guestComment = await createComment(deps, {
        actor: guestActor,
        threadId: entryThread.id,
        parentId: null,
        body: "<script>alert(1)</script>",
        requestId: guestRequest,
      });
      assert.equal(guestComment.body, "<script>alert(1)</script>");
      assert.equal(guestComment.authorName, "Guest");
      await assert.rejects(
        () => updateComment(deps, { actor: member(), commentId: guestComment.id, body: "Stolen", expectedRevision: guestComment.revision }),
        CommentForbiddenError,
      );
      await assert.rejects(
        () => updateComment(deps, { actor: { kind: "member", accountId: guestActor.accountId, name: "Same" }, commentId: guestComment.id, body: "Claimed", expectedRevision: guestComment.revision }),
        CommentForbiddenError,
      );
      await assert.rejects(
        () => updateComment(deps, { actor: { kind: "guest", accountId: "22222222-2222-4222-8222-222222222222", name: "Guest" }, commentId: guestComment.id, body: "Late", expectedRevision: 99 }),
        CommentConflictError,
      );
      const guestLayer = await readCommentSettingsView(deps, "cms.entry", entryThread.id);
      await deleteCommentConfig(deps, { scope: "type", targetType: "cms.entry", expectedVersion: guestLayer.type?.version ?? undefined });
      const hidden = await moderateComment(deps, guestComment.id, "hidden", guestComment.revision);
      const listed = await listPublicComments(deps, { threadId: entryThread.id, parentId: null, limit: 20 });
      assert.equal(listed.items[0]?.body, "");
      assert.equal(listed.items[0]?.placeholder, true);
      const ownerView = await listPublicComments(deps, {
        threadId: entryThread.id,
        parentId: null,
        limit: 20,
        actor: { kind: "guest", accountId: "22222222-2222-4222-8222-222222222222", name: "Guest" },
      });
      const hiddenItem = ownerView.items.find((item) => item.id === guestComment.id);
      assert.equal(hiddenItem?.body, "");
      assert.equal(hiddenItem?.actions?.edit, true);
      assert.equal(hiddenItem?.actions?.delete, true);
      const replayed = await createComment(deps, {
        actor: guestActor,
        threadId: entryThread.id,
        parentId: null,
        body: "<script>alert(1)</script>",
        requestId: guestRequest,
      });
      assert.equal(replayed.id, guestComment.id);
      assert.equal(replayed.body, "");
      const replaced = await updateComment(deps, {
        actor: { ...guestActor, name: "Guest" },
        commentId: guestComment.id,
        body: "Replaced",
        expectedRevision: hidden.revision,
      });
      assert.equal(replaced.body, "");
      assert.equal(replaced.placeholder, true);
      const kept = await createComment(deps, { actor: member(), threadId: entryThread.id, parentId: guestComment.id, body: "Still here", requestId: crypto.randomUUID() });
      assert.equal(kept.parentId, guestComment.id);
      await database.prepare("update cms_modules set status='inactive' where id=?").bind(posts.id).run();
      assert.equal((await readCommentAdminTarget(database, config, "cms.entry", post.id)).reason, "inactive-module");
      await assert.rejects(() => listPublicComments(deps, { threadId: entryThread.id, parentId: null, limit: 20 }), CommentUnavailableError);
      await database.prepare("update cms_modules set status='active' where id=?").bind(posts.id).run();
      const managed = await listAdminComments(deps, { threadId: entryThread.id, roots: true, page: 1, pageSize: 20 });
      assert.equal(managed.items[0]?.body, "Replaced");
      assert.equal(managed.items[0]?.id, hidden.id);
      assert.equal(managed.items[0]?.threadId, entryThread.id);
      assert.equal(managed.items[0]?.targetType, "cms.entry");
      assert.equal(managed.items[0]?.targetId, post.id);
      assert.equal(managed.items[0]?.target?.available, true);
      assert.equal(typeof managed.items[0]?.target.title, "string");
      assert.equal(managed.items.some((item) => item.id === kept.id), false);
      const guestRoot = managed.items.find((item) => item.id === guestComment.id);
      assert.equal(guestRoot?.mark, "pending");
      assert.equal(guestRoot?.replyCount, 1);
      assert.equal(guestRoot?.threadVisibility, "visible");
      assert.equal(typeof guestRoot?.threadRevision, "number");
      const replies = await listAdminComments(deps, { rootId: guestComment.id, page: 1, pageSize: 20 });
      assert.equal(replies.items.some((item) => item.id === kept.id && item.replyToName === "Guest"), true);
      const marked = await markComment(deps, kept.id, "useful", kept.revision);
      assert.equal(marked.mark, "useful");
      const useful = await listAdminComments(deps, { rootId: guestComment.id, mark: "useful", page: 1, pageSize: 20 });
      assert.equal(useful.total, 1);
      assert.equal(useful.items[0]?.id, kept.id);
      assert.equal(useful.marks.useful, 1);
      assert.equal(useful.marks.pending + useful.marks.useful + useful.marks.spam, replies.total);
      const today = new Date().toISOString().slice(0, 10);
      const activity = await readCommentActivity(deps.database, deps.config, { from: today, to: today, timeZone: "UTC" });
      assert.equal(activity.marks.pending + activity.marks.useful + activity.marks.spam, activity.totals.comments);
      assert.ok(activity.totals.comments >= 1);
      assert.ok(activity.totals.replies >= 1);
      assert.ok(activity.series.some((row) => row.comments > 0));
      await assert.rejects(
        () => readCommentActivity(deps.database, deps.config, { from: "2100-01-02", to: "2100-01-01", timeZone: "UTC" }),
        (error: unknown) => error instanceof CommentValidationError && error.message === "Invalid date range",
      );
      await assert.rejects(
        () => readCommentActivity(deps.database, deps.config, { from: "2100-01-01", to: "2101-01-02", timeZone: "UTC" }),
        (error: unknown) => error instanceof CommentValidationError && error.message === "Date range is too long",
      );
      await assert.rejects(() => markComment(deps, kept.id, "spam", kept.revision), CommentConflictError);
      const everyComment = await listAdminComments(deps, { page: 1, pageSize: 20 });
      assert.ok(everyComment.total >= managed.total);
      assert.equal((everyComment.items[0]?.targetType?.length ?? 0) > 0, true);
      const staff = await createAdminComment(deps, {
        targetType: "cms.entry",
        targetId: post.id,
        authorKind: "anonymous",
        body: " From the desk ",
      });
      assert.equal(staff.authorKind, "anonymous");
      assert.equal(staff.authorId, null);
      assert.equal(staff.authorName, "Anonymous");
      assert.equal(staff.body, "From the desk");
      assert.equal(staff.parentId, null);
      assert.equal(staff.threadId, entryThread.id);
      const staffReply = await createAdminComment(deps, {
        parentId: staff.id,
        authorKind: "anonymous",
        body: "Follow up",
      });
      assert.equal(staffReply.parentId, staff.id);
      assert.equal(staffReply.threadId, staff.threadId);
      assert.equal(staffReply.replyToName, "Anonymous");
      await assert.rejects(
        () => updateComment(deps, { actor: member(), commentId: staff.id, body: "Stolen", expectedRevision: staff.revision }),
        CommentForbiddenError,
      );
      const privateStaff = await createAdminComment(deps, {
        targetType: "cms.entry",
        targetId: secret.id,
        authorKind: "anonymous",
        body: "Private entry",
      });
      assert.notEqual(privateStaff.threadId, entryThread.id);
      const hiddenStaff = await updateCommentThread(deps, privateStaff.threadId, "hidden", privateStaff.threadRevision ?? 0);
      const whileHidden = await createAdminComment(deps, {
        parentId: privateStaff.id,
        authorKind: "anonymous",
        body: "Still recorded",
      });
      assert.equal(whileHidden.threadId, hiddenStaff.id);
      assert.equal(whileHidden.threadVisibility, "hidden");
      await assert.rejects(
        () => createAdminComment(deps, { targetType: "cms.entry", targetId: "missing-entry", authorKind: "anonymous", body: "No" }),
        CommentValidationError,
      );
      await assert.rejects(
        () => createAdminComment(deps, { authorKind: "anonymous", body: "No target" }),
        CommentValidationError,
      );
      const staffListed = await listAdminComments(deps, { rootId: staff.id, page: 1, pageSize: 20 });
      assert.equal(staffListed.total, 1);
      assert.equal(staffListed.items[0]?.authorKind, "anonymous");
      const ascribed = await createAdminComment(deps, {
        parentId: staff.id,
        authorKind: "member",
        authorId: "33333333-3333-4333-8333-333333333333",
        authorName: " Ada ",
        body: "<p>Hello</p>",
      });
      assert.equal(ascribed.authorKind, "member");
      assert.equal(ascribed.authorId, "33333333-3333-4333-8333-333333333333");
      assert.equal(ascribed.authorName, "Ada");
      assert.equal(ascribed.body, "<p>Hello</p>");
      assert.equal(ascribed.replyToName, "Anonymous");
      await assert.rejects(
        () => createAdminComment(deps, { parentId: staff.id, authorKind: "guest", body: "No account" }),
        CommentValidationError,
      );
      await assert.rejects(
        () => createAdminComment(deps, { parentId: staff.id, authorKind: "anonymous", body: "<script>alert(1)</script>" }),
        CommentValidationError,
      );
      const padded = ` ${"a".repeat(5000)} `;
      const accepted = commentValidator.sessionCreate.safeParse({
        threadId: entryThread.id,
        parentId: null,
        body: padded,
        requestId: crypto.randomUUID(),
      });
      assert.equal(accepted.success, true);
      assert.equal((await createComment(deps, { actor: member(), threadId: entryThread.id, parentId: null, body: padded, requestId: crypto.randomUUID() })).body, "a".repeat(5000));
      await assert.rejects(
        () => createComment(deps, { actor: member(), threadId: entryThread.id, parentId: null, body: "a".repeat(5001), requestId: crypto.randomUUID() }),
        CommentValidationError,
      );
      const emoji = "😀".repeat(5000);
      assert.equal((await createComment(deps, { actor: member(), threadId: entryThread.id, parentId: null, body: emoji, requestId: crypto.randomUUID() })).body, emoji);
      const emojiName = `${"a".repeat(79)}😀z`;
      const named = await createComment(deps, {
        actor: { kind: "member", accountId: crypto.randomUUID(), name: emojiName },
        threadId: entryThread.id,
        parentId: null,
        body: "Named",
        requestId: crypto.randomUUID(),
      });
      assert.equal(named.authorName, `${"a".repeat(79)}😀`);
      assert.equal(commentValidator.sessionCreate.safeParse({
        threadId: entryThread.id,
        parentId: null,
        body: "a".repeat(10_001),
        requestId: crypto.randomUUID(),
      }).success, false);

      await writeCommentConfig(deps, { scope: "global", value: fullSettings(["anonymous"], { windowSeconds: 120, anonymousLimit: 1, accountLimit: 1 }) });
      const requestId = crypto.randomUUID();
      await createComment(deps, { actor: anonymous(), threadId: entryThread.id, parentId: null, body: "Once", requestId, ticket: "ticket-1" });
      assert.equal(tickets, 1);
      assert.equal(commentValidator.anonymousCreate.safeParse({
        threadId: entryThread.id,
        parentId: null,
        body: "Once",
        requestId,
      }).success, true);
      assert.equal(commentValidator.anonymousCreate.safeParse({
        threadId: entryThread.id,
        parentId: null,
        body: "Once",
        requestId,
        ticket: "ticket-1",
      }).success, true);
      await createComment(deps, { actor: anonymous(), threadId: entryThread.id, parentId: null, body: "Once", requestId });
      assert.equal(tickets, 1);
      await assert.rejects(
        () => createComment(deps, { actor: anonymous(), threadId: entryThread.id, parentId: null, body: "Again", requestId: crypto.randomUUID() }),
        (error: unknown) => error instanceof CommentValidationError && error.message === "Complete the challenge before commenting",
      );
      await assert.rejects(
        () => createComment(deps, { actor: anonymous(), threadId: entryThread.id, parentId: null, body: "Again", requestId: crypto.randomUUID(), ticket: "ticket-2" }),
        CommentRateLimitError,
      );
    } finally {
      database.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

describe("anonymous comment retry", () => {
  it("replays a sent request before asking for another slider", () => {
    assert.equal(anonymousPostStep({ requestSent: false }), "slider");
    assert.equal(anonymousPostStep({ requestSent: true }), "send");
    assert.equal(anonymousPostStep({
      requestSent: true,
      replay: { ok: true, code: "", message: "" },
    }), "send");
    assert.equal(anonymousPostStep({
      requestSent: true,
      replay: { ok: false, code: "comment_rate_limited", message: "Too many comments" },
    }), "send");
    assert.equal(anonymousPostStep({
      requestSent: true,
      replay: { ok: false, code: "comment_invalid", message: "Complete the challenge before commenting" },
    }), "slider-then-send");
  });

  it("offers a guest session when that identity can comment", () => {
    assert.equal(offerGuestSession({ allowedGuest: true, guestSession: false }), true);
    assert.equal(offerGuestSession({ allowedGuest: true, guestSession: true }), false);
    assert.equal(offerGuestSession({ allowedGuest: false, guestSession: false }), false);
    assert.equal(commentComposerNotice({ allowed: ["guest"], memberSession: true, guestSession: false }), "");
    assert.equal(commentComposerNotice({ allowed: ["member"], memberSession: false, guestSession: false }), "Sign in to comment.");
    assert.equal(commentComposerNotice({ allowed: [], memberSession: false, guestSession: false }), "Commenting is not available.");
    assert.equal(commentComposerNotice({ allowed: ["member"], memberSession: true, guestSession: false }), "");
  });

  it("chooses a posting identity independently of the visitor label", () => {
    assert.equal(commentPostingAudience(["anonymous", "guest"], false, false), "anonymous");
    assert.equal(commentPostingAudience(["anonymous", "guest"], false, true), "guest");
    assert.equal(commentPostingAudience(["guest"], false, false), "guest");
    assert.equal(commentPostingAudience(["anonymous"], false, true), "anonymous");
    assert.equal(commentPostingAudience(["member", "guest"], true, true), "member");
    assert.equal(commentPostingAudience(["member"], false, false), undefined);
  });

  it("starts a new comment when the same request changed", () => {
    assert.equal(commentCreateRetry(409, "Comment request conflict"), "replace");
    assert.equal(commentCreateRetry(409, "Comment revision conflict"), "keep");
    assert.equal(commentCreateRetry(409, "Comment thread changed", "comment_conflict"), "replace");
    assert.equal(commentCreateRetry(400, "Complete the challenge before commenting", "comment_challenge"), "replace");
    assert.equal(commentCreateRetry(400, "Complete the challenge before commenting", "comment_invalid"), "keep");
    assert.equal(commentCreateRetry(429, "Comment rate limit exceeded", "comment_rate_limited"), "keep");
  });

  it("replaces the anonymous request after a failed slider", () => {
    assert.equal(anonymousRequestAfterChallenge("failed"), "replace");
    assert.equal(anonymousRequestAfterChallenge("cancelled"), "keep");
    assert.equal(anonymousRequestAfterChallenge("unavailable"), "keep");
    assert.equal(anonymousRequestAfterChallenge("ticket"), "keep");
  });

  it("drops edit and delete while a theme preview is open", () => {
    const actions = { edit: true, delete: true };
    assert.equal(visibleCommentActions(true, actions), undefined);
    assert.deepEqual(visibleCommentActions(false, actions), actions);
  });

  it("lets only the newest comment list replace the page", () => {
    const dom = new JSDOM(`<div data-comment-list id="list"></div>`);
    const list = dom.window.document.getElementById("list");
    assert.ok(list instanceof dom.window.HTMLElement);
    const first = beginCommentListRender(list);
    const second = beginCommentListRender(list);
    assert.equal(first.canApply(), false);
    assert.equal(second.canApply(), true);
    second.markApplied();
    assert.equal(commentListStillApplied(list, second.serial), true);
    assert.equal(commentListStillApplied(list, first.serial), false);
    const third = beginCommentListRender(list);
    assert.equal(second.canApply(), false);
    assert.equal(third.canApply(), true);
    assert.equal(commentListStillApplied(list, second.serial), true);
  });

  it("keeps a newer saved comment when an older page arrives", () => {
    const saved = { revision: 3, body: "saved" };
    const stale = { revision: 2, body: "old" };
    assert.equal(preferCommentItem(saved, stale), saved);
    assert.equal(preferCommentItem(stale, saved), saved);
    assert.equal(preferCommentItem(saved, { revision: 3, body: "server" }).body, "server");
    assert.equal(preferCommentItem(undefined, stale), stale);
  });

  it("records the parent comments around an open nested draft", () => {
    const dom = new JSDOM(`<div data-comment-list><article data-comment-id="a"><div data-comment-children><article data-comment-id="b"><textarea>kept</textarea></article></div></article><article data-comment-id="c1"><textarea>top</textarea></article></div>`);
    const list = dom.window.document.querySelector("[data-comment-list]");
    assert.ok(list);
    assert.deepEqual(commentDraftPath(list), { id: "b", value: "kept", ancestors: ["a"] });
  });

  it("puts an open draft back on the same comment after the list is replaced", () => {
    const dom = new JSDOM(`<div data-comment-list><article data-comment-id="c1"><p>old</p><textarea>kept</textarea></article></div>`);
    const list = dom.window.document.querySelector("[data-comment-list]");
    assert.ok(list);
    assert.deepEqual(takeOpenCommentDraft(list), { id: "c1", value: "kept" });
    list.innerHTML = `<article data-comment-id="c1"><p>old</p><button>Edit</button></article>`;
    const edit = list.querySelector("button");
    assert.ok(edit);
    edit.addEventListener("click", () => {
      const field = dom.window.document.createElement("textarea");
      field.value = "server";
      edit.replaceWith(field);
    });
    assert.equal(restoreOpenCommentDraft(list, { id: "c1", value: "kept" }), true);
    assert.equal(list.querySelector("textarea")?.value, "kept");
  });

  it("closes a reopened editor when the saved comment is applied", () => {
    const dom = new JSDOM(`<div><article data-comment-id="c1"><strong>Member</strong><time>1m</time><div><textarea>draft</textarea></div><button data-editing="1">Edit</button><article data-comment-id="c2"><textarea>child</textarea><button>Edit</button></article></article></div>`);
    const root = dom.window.document.body;
    const createdAt = new Date(Date.now() - 120_000).toISOString();
    assert.equal(syncVisibleComment(root, "c1", { text: "saved", authorName: "Member", placeholder: false, createdAt, editedAt: new Date().toISOString() }), true);
    const parent = root.querySelector("[data-comment-id='c1']");
    assert.ok(parent);
    const paragraph = parent.querySelector(":scope > p");
    assert.equal(paragraph?.textContent, "saved");
    assert.equal(paragraph?.className.includes("whitespace-pre-wrap"), true);
    assert.match(parent.querySelector(":scope > time")?.textContent ?? "", / · edited$/);
    const older = new Date(Date.now() - 400 * 86_400_000).toISOString();
    const recent = new Date(Date.now() - 10 * 86_400_000).toISOString();
    assert.equal(syncVisibleComment(root, "c1", { text: "saved", authorName: "Member", placeholder: false, createdAt: recent, editedAt: null }), true);
    assert.equal((parent.querySelector(":scope > time")?.textContent ?? "").includes(String(new Date().getFullYear())), false);
    assert.equal(syncVisibleComment(root, "c1", { text: "saved", authorName: "Member", placeholder: false, createdAt: older, editedAt: null }), true);
    assert.match(parent.querySelector(":scope > time")?.textContent ?? "", new RegExp(String(new Date(older).getFullYear())));
    assert.equal(parent.querySelector(":scope > div > textarea"), null);
    assert.equal(parent.querySelector(":scope > button")?.getAttribute("data-editing"), null);
    assert.equal(parent.querySelector("[data-comment-id='c2'] textarea")?.textContent, "child");
  });

  it("updates a replaced comment node with the saved text", () => {
    const dom = new JSDOM(`<article data-comment-id="c1"><strong>Ada</strong><span data-comment-account>@member</span><span data-comment-dot>·</span><p>old</p><div><button>Reply</button><button>Edit</button><button>Delete</button></div><article data-comment-id="c2"><strong>Bea</strong><span data-comment-dot>·</span><p>child</p><button>Edit</button></article></article>`);
    const root = dom.window.document;
    assert.equal(syncVisibleComment(root, "c1", { text: "This comment is unavailable.", authorName: "", placeholder: true }), true);
    assert.equal(root.querySelector("[data-comment-id=c1] > p")?.textContent, "This comment is unavailable.");
    assert.equal(root.querySelector("[data-comment-id=c1] > strong")?.textContent, "");
    assert.equal(root.querySelector("[data-comment-id=c1] > [data-comment-account]"), null);
    assert.equal(root.querySelector("[data-comment-id=c1] > [data-comment-dot]"), null);
    assert.equal(root.querySelector("[data-comment-id=c2] > [data-comment-dot]")?.textContent, "·");
    assert.equal(root.querySelector("[data-comment-id=c2] > p")?.textContent, "child");
    assert.equal(root.querySelector("[data-comment-id=c2] button")?.textContent, "Edit");
    assert.deepEqual([...root.querySelectorAll("[data-comment-id=c1] > div > button")].map((button) => button.textContent), ["Reply"]);
    assert.equal(syncVisibleComment(root, "missing", { text: "next", authorName: "Ada", placeholder: false }), false);
  });

  it("renders safe comment html and keeps unsafe markup as text", () => {
    const dom = new JSDOM(`<article data-comment-id="c1"><p>old</p></article><article data-comment-id="c2"><p>old</p></article><article data-comment-id="c3"><p>old</p></article><article data-comment-id="c4"><p>old</p></article>`);
    const root = dom.window.document;
    assert.equal(syncVisibleComment(root, "c1", { text: "<p>Hello <strong>there</strong></p>", authorName: "Ada", placeholder: false }), true);
    const rich = root.querySelector("[data-comment-id=c1] [data-comment-body]");
    assert.equal(rich?.querySelector("strong")?.textContent, "there");
    assert.equal(rich?.textContent, "Hello there");
    assert.equal(syncVisibleComment(root, "c2", { text: "<script>alert(1)</script>", authorName: "Ada", placeholder: false }), true);
    assert.equal(root.querySelector("[data-comment-id=c2] > p")?.textContent, "<script>alert(1)</script>");
    assert.equal(syncVisibleComment(root, "c3", { text: "<3 thanks", authorName: "Ada", placeholder: false }), true);
    assert.equal(root.querySelector("[data-comment-id=c3] > p")?.textContent, "<3 thanks");
    assert.equal(syncVisibleComment(root, "c4", {
      text: '<p><a href="//evil.example/phish">phish</a><a href="/\\evil.example">slash</a><a href="https://ok.example/a">ok</a><a href="/local">local</a><a href="&#106;avascript:alert(1)">code</a></p>',
      authorName: "Ada",
      placeholder: false,
    }), true);
    const links = [...root.querySelectorAll("[data-comment-id=c4] a")].map((link) => link.getAttribute("href"));
    assert.deepEqual(links, [null, null, "https://ok.example/a", "/local", null]);
  });

  it("keeps a cancelled comment on the page when the save returns", () => {
    const dom = new JSDOM(`<article><div id="editor"><textarea></textarea></div></article>`);
    const editor = dom.window.document.getElementById("editor");
    const body = dom.window.document.createElement("p");
    assert.ok(editor instanceof dom.window.HTMLElement);
    restoreCommentBody(editor, body, "This comment is unavailable.");
    assert.equal(editor.isConnected, false);
    assert.equal(body.textContent, "This comment is unavailable.");
    assert.equal(dom.window.document.querySelector("article")?.contains(body), true);

    const parked = dom.window.document.createElement("div");
    restoreCommentBody(parked, body, "saved");
    assert.equal(body.isConnected, true);
    assert.equal(body.textContent, "saved");
    assert.equal(dom.window.document.querySelector("article")?.contains(body), true);
  });

  it("creates a visitor session only on posting a reply with ownership", async () => {
    const dom = new JSDOM(`<section data-comment-root data-target-type="cms.site" data-target-id="site" data-preview="false"><p data-comment-message></p><form data-comment-form><div data-comment-identities></div><textarea data-comment-body></textarea><button type="submit">Post</button></form><div data-comment-list></div></section>`);
    const previous = {
      document: globalThis.document,
      HTMLElement: globalThis.HTMLElement,
      HTMLButtonElement: globalThis.HTMLButtonElement,
      fetch: globalThis.fetch,
    };
    const item = {
      id: "comment-1",
      parentId: null,
      authorName: "Guest",
      authorKind: "guest",
      body: "Hello",
      placeholder: false,
      createdAt: "2026-11-01T00:00:00.000Z",
      editedAt: null,
      revision: 1,
      hasReplies: false,
    };
    let releaseCreate: (response: Response) => void = () => {};
    const createGate = new Promise<Response>((resolve) => {
      releaseCreate = resolve;
    });
    let guestSession = false;
    let sessionAttempts = 0;
    const posts: { parentId: string | null; body: string; requestId: string }[] = [];
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    globalThis.document = dom.window.document;
    globalThis.HTMLElement = dom.window.HTMLElement;
    globalThis.HTMLButtonElement = dom.window.HTMLButtonElement;
    globalThis.fetch = async (input, init) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (url.includes("/member/comment/thread")) return json(401, { error: { message: "Unauthorized", code: "unauthorized" } });
      if (url.includes("/guest/comment/thread") && !guestSession) return json(401, { error: { message: "Unauthorized" } });
      if (url.includes("/comment/thread")) return json(200, { data: { thread: { id: "thread-1" }, policy: { enabled: true, allowReplies: true, allowAuthorEdit: true, allowedAuthors: ["guest", "anonymous"], canCreate: true } } });
      if (url.includes("/identity/read")) return json(200, { data: { sessions: { guest: guestSession, member: false } } });
      if (url.includes("/guest-session/create")) {
        sessionAttempts += 1;
        if (sessionAttempts === 1) return json(503, { error: { message: "Session unavailable" } });
        guestSession = true;
        return json(201, { data: { account: { id: "visitor-1" } } });
      }
      if (method === "GET" && url.includes("/comment/list")) return json(200, { data: { items: [item], nextCursor: null } });
      if (method === "POST" && url.includes("/guest/comment/create")) {
        posts.push(JSON.parse(String(init?.body)));
        if (posts.length === 1) return new Response("<html>Temporary error</html>");
        return createGate;
      }
      return json(500, { error: { message: "unexpected", code: "unexpected" } });
    };
    try {
      const root = dom.window.document.querySelector<HTMLElement>("[data-comment-root]");
      assert.ok(root);
      mountComment(root);
      await waitFor(() => root.querySelector("[data-comment-id]") !== null);
      const reply = [...root.querySelectorAll("button")].find((button) => button.textContent === "Reply");
      assert.ok(reply);
      reply.click();
      assert.equal(root.querySelector("[data-comment-cancel-reply]")?.textContent, "Cancel reply");
      assert.equal(root.querySelector("[data-comment-identities] button")?.textContent, "Visitor");
      assert.equal(root.querySelector("article strong")?.textContent, "Visitor");
      const manage = root.querySelector<HTMLInputElement>('[type="checkbox"]');
      assert.ok(manage);
      assert.equal(manage.checked, false);
      manage.click();
      assert.equal(sessionAttempts, 0);
      assert.equal(root.querySelector("[data-comment-cancel-reply]")?.textContent, "Cancel reply");
      const field = root.querySelector("textarea");
      const form = root.querySelector("form");
      assert.ok(field && form);
      field.value = "hello";
      form.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }));
      await waitFor(() => root.querySelector("[data-comment-message]")?.textContent === "Session unavailable");
      assert.equal(field.value, "hello");
      assert.equal(posts.length, 0);
      assert.ok(root.querySelector("[data-comment-cancel-reply]"));
      form.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }));
      await waitFor(() => posts.length === 1);
      assert.equal(sessionAttempts, 2);
      assert.equal(posts[0]?.parentId, item.id);
      assert.equal(posts[0]?.body, "hello");
      await waitFor(() => root.querySelector("button[type=submit]")?.hasAttribute("disabled") === false);
      assert.equal(field.value, "hello");
      assert.equal(root.querySelector("[data-comment-message]")?.textContent, "Could not post this comment.");
      form.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }));
      await waitFor(() => posts.length === 2);
      assert.equal(posts[1]?.requestId, posts[0]?.requestId);
      root.querySelector<HTMLButtonElement>("[data-comment-cancel-reply]")?.click();
      releaseCreate(json(201, { data: { ...item, id: "comment-2", parentId: item.id, body: "hello", revision: 1 } }));
      await waitFor(() => root.querySelector("button[type=submit]")?.hasAttribute("disabled") === false);
      assert.equal(field.value, "hello");
      assert.equal(root.querySelector("[data-comment-message]")?.textContent, "");
    } finally {
      globalThis.document = previous.document;
      globalThis.HTMLElement = previous.HTMLElement;
      globalThis.HTMLButtonElement = previous.HTMLButtonElement;
      globalThis.fetch = previous.fetch;
    }
  });
});

function waitFor(ready: () => boolean) {
  const start = Date.now();
  return new Promise<void>((resolve, reject) => {
    const tick = () => {
      if (ready()) {
        resolve();
        return;
      }
      if (Date.now() - start > 2000) {
        reject(new Error("timed out waiting for the comment widget"));
        return;
      }
      setTimeout(tick, 10);
    };
    tick();
  });
}

describe("comment schema translation", () => {
  it("keeps the composite parent key in postgres and mysql sql", async () => {
    const sql = renderSqlSchema(commentTables);
    const postgres = translateSqliteScript(sql).join("\n");
    const mysql = sql.split(";").map((statement) => statement.trim()).filter(Boolean).map((statement) => translateSqliteSubsetSqlForMysql(statement)).join("\n");
    for (const translated of [postgres, mysql]) {
      assert.match(translated, /comment_items_parent_fk/i);
      assert.match(translated, /foreign key\s*\(\s*thread_id\s*,\s*parent_id\s*\)\s*references comment_items\s*\(\s*thread_id\s*,\s*id\s*\)/i);
    }
  });
});

function fullSettings(authors: string[], quota = { windowSeconds: 120, anonymousLimit: 10, accountLimit: 30 }) {
  return {
    policy: { enabled: true, allowedAuthors: authors, allowReplies: true, allowAuthorEdit: true, allowAuthorDelete: true },
    quota,
  };
}

function anonymous() {
  return { kind: "anonymous" as const, accountId: null, name: null };
}

function member() {
  return { kind: "member" as const, accountId: "11111111-1111-4111-8111-111111111111", name: "Ada" };
}

async function clearCache(cache: Cache) {
  for (const key of await cache.list()) await cache.delete(key);
}

function memoryCache(): Cache {
  const values = new Map<string, string>();
  return {
    async get(key) { return values.get(key) ?? null; },
    async put(key, value) { values.set(key, value); },
    async delete(key) { values.delete(key); },
    async getMany(keys: readonly string[]) { return Promise.all(keys.map((key: string) => this.get(key))); },
    async list() { return [...values.keys()]; },
  };
}
