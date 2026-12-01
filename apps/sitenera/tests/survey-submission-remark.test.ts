import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { createSqliteDatabase, loadSqliteConstructor } from "@platform/database/sqlite.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import { guestTables } from "@service/features/guest/tables.ts";
import { memberTables } from "@service/features/member/tables.ts";
import { listAfterRemarkSave, surveyRemarkFilters } from "@admin/features/survey/lib/submission-list.ts";
import { listSubmissions, remarkSubmission } from "@service/features/survey/inbox.ts";
import { surveyTables } from "@service/features/survey/tables.ts";
import { surveyValidator } from "@service/features/survey/validator.ts";

describe("survey submission remark filter", () => {
  it("drops a saved row when it no longer matches the remark filter", () => {
    const listed = {
      items: [
        { id: "blank", mark: "pending" as const, remark: "" },
        { id: "noted", mark: "spam" as const, remark: "Follow up" },
      ],
      total: 2,
      marks: { pending: 1, useful: 0, spam: 1 },
    };
    const added = listAfterRemarkSave(listed, listed.items[0], "Follow up", "absent");
    assert.deepEqual(added, {
      items: [{ id: "noted", mark: "spam", remark: "Follow up" }],
      total: 1,
      marks: { pending: 0, useful: 0, spam: 1 },
    });
    const edited = listAfterRemarkSave(listed, listed.items[1], "Later", "present");
    assert.equal(edited?.items?.find((item) => item.id === "noted")?.remark, "Later");
    assert.equal(edited?.total, 2);
    const cleared = listAfterRemarkSave(listed, listed.items[1], "   ", "present");
    assert.deepEqual(cleared?.items?.map((item) => item.id), ["blank"]);
    assert.equal(cleared?.total, 1);
    assert.equal(cleared?.marks?.spam, 0);
    assert.equal(listAfterRemarkSave(undefined, listed.items[0], "Later", "present"), undefined);
    const elsewhere = { id: "other", mark: "useful" as const };
    assert.equal(listAfterRemarkSave(listed, elsewhere, "Later", "absent"), listed);
    const staleRow = { id: "noted", mark: "pending" };
    const staleMark = listAfterRemarkSave(
      { items: [{ id: "noted", mark: "spam", remark: "Follow up" }], total: 1, marks: { pending: 1, useful: 0, spam: 1 } },
      staleRow,
      "",
      "present",
    );
    assert.equal(staleMark?.marks?.spam, 0);
    assert.equal(staleMark?.marks.pending, 1);
    assert.equal(staleMark?.total, 0);
  });

  it("keeps submissions with a remark separate from submissions without one", async () => {
    const presentQuery = surveyValidator.submissions.parse({ page: ["1"], pageSize: ["20"], remark: ["present"] });
    assert.equal(presentQuery.remark, "present");
    assert.equal(surveyValidator.submissions.parse({ page: ["1"], pageSize: ["20"] }).remark, undefined);
    assert.throws(() => surveyValidator.submissions.parse({ page: ["1"], pageSize: ["20"], remark: ["follow"] }));
    for (const remark of surveyRemarkFilters) {
      assert.equal(surveyValidator.submissions.parse({ page: ["1"], pageSize: ["20"], remark: [remark] }).remark, remark);
    }

    const directory = await mkdtemp(join(tmpdir(), "sitenera-survey-remark-"));
    const Sqlite = await loadSqliteConstructor();
    const database = createSqliteDatabase(join(directory, "form.sqlite"), Sqlite);
    try {
      database.execute(renderSqlSchema([...guestTables, ...memberTables, ...surveyTables]));
      const now = "2026-01-01T00:00:00.000Z";
      const surveyId = crypto.randomUUID();
      database.prepare(
        "insert into survey_definitions (id, key, remark, status, identity_policy, duplicate_policy, structure_json, copy_json, created_at, updated_at) values (?, 'contact', 'Follow up', 'published', 'anonymous', 'visitor', '{\"questions\":[]}', '{\"questions\":{}}', ?, ?)",
      ).bind(surveyId, now, now).run();
      const insertSession = (remark: string | null, mark: string, code: string) => {
        const id = crypto.randomUUID();
        database.prepare(
          "insert into survey_sessions (id, survey_kind, survey_id, status, respondent_kind, client_token, public_code, mark, remark, locale, page_path, submitted_at, created_at, updated_at) values (?, 'survey', ?, 'submitted', 'anonymous', ?, ?, ?, ?, 'en', '/', ?, ?, ?)",
        ).bind(id, surveyId, crypto.randomUUID(), code, mark, remark, now, now, now).run();
        return id;
      };
      const blank = insertSession(null, "pending", "BLANK");
      const spaces = insertSession("   ", "useful", "SPACE");
      const noted = insertSession(null, "spam", "NOTED");
      assert.deepEqual(await remarkSubmission(database, "site", noted, "  Follow up "), { id: noted, remark: "Follow up" });

      const withRemark = await listSubmissions(database, "site", surveyId, 0, 20, undefined, undefined, undefined, undefined, presentQuery.remark);
      assert.equal(withRemark.total, 1);
      assert.equal(withRemark.items[0]?.id, noted);
      assert.equal(withRemark.items[0]?.remark, "Follow up");
      assert.deepEqual(withRemark.marks, { pending: 0, useful: 0, spam: 1 });

      const withoutRemark = await listSubmissions(database, "site", surveyId, 0, 20, undefined, undefined, undefined, undefined, "absent");
      assert.equal(withoutRemark.total, 2);
      assert.deepEqual(withoutRemark.items.map((item) => item.id).sort(), [blank, spaces].sort());
      assert.deepEqual(withoutRemark.marks, { pending: 1, useful: 1, spam: 0 });

      assert.equal((await listSubmissions(database, "site", surveyId, 0, 20)).total, 3);
      assert.equal((await listSubmissions(database, "site", surveyId, 0, 20, undefined, "spam", undefined, undefined, "present")).total, 1);
      assert.equal((await listSubmissions(database, "site", surveyId, 0, 20, "follow", undefined, undefined, undefined, "absent")).total, 0);
      assert.equal((await listSubmissions(database, "site", surveyId, 0, 20, "follow", undefined, undefined, undefined, "present")).total, 1);

      const collectionId = crypto.randomUUID();
      database.prepare(
        "insert into survey_collection_definitions (id, key, remark, status, identity_policy, duplicate_policy, structure_json, copy_json, created_at, updated_at) values (?, 'intake', 'Collection title', 'published', 'anonymous', 'unlimited', '{\"questions\":[]}', '{\"questions\":{}}', ?, ?)",
      ).bind(collectionId, now, now).run();
      const collectionBlank = insertSession(null, "pending", "CBLANK");
      database.prepare("update survey_sessions set survey_kind='collection', survey_id=? where id=?").bind(collectionId, collectionBlank).run();
      const collectionNoted = insertSession("Note", "spam", "CNOTE");
      database.prepare("update survey_sessions set survey_kind='collection', survey_id=? where id=?").bind(collectionId, collectionNoted).run();
      const collectionPresent = await listSubmissions(database, "site", collectionId, 0, 20, undefined, undefined, undefined, undefined, "present");
      assert.equal(collectionPresent.total, 1);
      assert.equal(collectionPresent.items[0]?.id, collectionNoted);
      assert.equal(collectionPresent.items[0]?.remark, "Note");
      assert.equal(collectionPresent.items[0]?.surveyTitle, "Collection title");
      assert.equal((await listSubmissions(database, "site", collectionId, 0, 20, undefined, undefined, undefined, undefined, "absent")).total, 1);
      assert.equal((await listSubmissions(database, "site", collectionId, 0, 20, "collection title", undefined, undefined, undefined, "present")).total, 0);
      assert.equal((await listSubmissions(database, "site", surveyId, 0, 20, undefined, undefined, undefined, undefined, "present")).total, 1);

      assert.deepEqual(await remarkSubmission(database, "site", noted, "   "), { id: noted, remark: "" });
      assert.equal((await listSubmissions(database, "site", surveyId, 0, 20, undefined, undefined, undefined, undefined, "present")).total, 0);
      assert.equal((await listSubmissions(database, "site", surveyId, 0, 20, undefined, undefined, undefined, undefined, "absent")).total, 3);

      const memberId = crypto.randomUUID();
      const guestId = crypto.randomUUID();
      database.prepare(
        "insert into member_accounts (id, account, name, password_hash, status, created_at, updated_at) values (?, 'member-a', 'Member', 'hash', 'active', ?, ?)",
      ).bind(memberId, now, now).run();
      database.prepare(
        "insert into guest_accounts (id, created_at, updated_at) values (?, ?, ?)",
      ).bind(guestId, now, now).run();
      const insertAccountSession = (kind: "member" | "guest", accountId: string, remark: string | null, mark: string, code: string) => {
        const id = crypto.randomUUID();
        database.prepare(
          "insert into survey_sessions (id, survey_kind, survey_id, status, respondent_kind, member_account_id, guest_account_id, client_token, public_code, mark, remark, locale, page_path, submitted_at, created_at, updated_at) values (?, 'survey', ?, 'submitted', ?, ?, ?, ?, ?, ?, ?, 'en', '/', ?, ?, ?)",
        ).bind(
          id,
          surveyId,
          kind,
          kind === "member" ? accountId : null,
          kind === "guest" ? accountId : null,
          crypto.randomUUID(),
          code,
          mark,
          remark,
          now,
          now,
          now,
        ).run();
        return id;
      };
      const memberNoted = insertAccountSession("member", memberId, "Kept", "pending", "MEMO");
      insertAccountSession("guest", guestId, null, "useful", "GUEST");
      const memberPresent = await listSubmissions(database, "site", surveyId, 0, 20, undefined, undefined, memberId, "member", "present");
      assert.equal(memberPresent.total, 1);
      assert.equal(memberPresent.items[0]?.id, memberNoted);
      assert.deepEqual(memberPresent.marks, { pending: 1, useful: 0, spam: 0 });
      assert.equal((await listSubmissions(database, "site", surveyId, 0, 20, undefined, undefined, memberId, "guest", "present")).total, 0);
      assert.equal((await listSubmissions(database, "site", surveyId, 0, 20, undefined, undefined, guestId, "guest", "present")).total, 0);
      assert.equal((await listSubmissions(database, "site", surveyId, 0, 20, undefined, undefined, guestId, "guest", "absent")).total, 1);
      assert.equal((await listSubmissions(database, "site", surveyId, 0, 20, undefined, undefined, memberId, undefined, "absent")).total, 0);

      const second = insertAccountSession("member", memberId, "Second", "spam", "SECOND");
      const firstPage = await listSubmissions(database, "site", surveyId, 0, 1, undefined, undefined, undefined, undefined, "present");
      const nextPage = await listSubmissions(database, "site", surveyId, 1, 1, undefined, undefined, undefined, undefined, "present");
      const pastPage = await listSubmissions(database, "site", surveyId, 2, 1, undefined, undefined, undefined, undefined, "present");
      assert.equal(firstPage.total, 2);
      assert.equal(nextPage.total, 2);
      assert.equal(pastPage.total, 2);
      assert.deepEqual(firstPage.marks, { pending: 1, useful: 0, spam: 1 });
      assert.deepEqual(nextPage.marks, { pending: 1, useful: 0, spam: 1 });
      assert.deepEqual([firstPage.items[0]?.id, nextPage.items[0]?.id].sort(), [memberNoted, second].sort());
      assert.equal(pastPage.items.length, 0);
    } finally {
      database.close();
      await rm(directory, { recursive: true, force: true });
    }
  });
});
