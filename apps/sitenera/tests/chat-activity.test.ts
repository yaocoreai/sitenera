import { translationSourceIntentTable } from "@service/common/translation/source-intent-table.ts";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { openDuckDBTelemetry } from "@platform/telemetry/duckdb.ts";
import { createSqliteDatabase, loadSqliteConstructor } from "@platform/database/sqlite.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import type { Database } from "@platform/capability/contracts.ts";
import { configTables } from "@service/common/config/tables.ts";
import {
  cardActivityInputs,
  recordChatActivity,
  searchActivityInputs,
  ticketActivityInputs,
  type ChatActivitySource,
} from "@service/features/chat/activity.ts";
import { readChatActivity } from "@service/features/chat/report.ts";
import { chatActivityRollupClock, closeChatActivityPeriods } from "@service/features/chat/rollup.ts";
import { chatTables } from "@service/features/chat/tables.ts";
import { cmsTables } from "@service/features/cms/tables.ts";
import { createCmsSiteService } from "@service/features/cms/site/service.ts";

const past = new Date("2026-06-14T12:00:00.000Z");
const now = new Date("2026-06-15T12:00:00.000Z");

describe("chat activity", () => {
  it("counts a window open once and does not replay a resumed transcript", () => {
    const card = { kind: "card", card: { id: "11111111-1111-4111-8111-111111111111", type: "text" } };
    assert.deepEqual(ticketActivityInputs({ store: true, openedTicket: "ticket", messages: [card] }), []);
    const preview = ticketActivityInputs({ store: false, openedTicket: "", path: "/pricing", locale: "en", messages: [card] });
    assert.equal(preview[0]?.event, "open");
    assert.equal(preview[1]?.event, "card");
    assert.equal(preview[1]?.messageId, card.card.id);
    const resumed = ticketActivityInputs({
      store: false,
      requestedTicket: "ticket",
      openedTicket: "ticket",
      messages: [card],
    });
    assert.deepEqual(resumed.map((point) => point.event), ["open"]);
    assert.equal(cardActivityInputs([{ kind: "text" }, card]).length, 1);
  });

  it("shares one search id across the keywords that were actually used", () => {
    assert.deepEqual(searchActivityInputs(["", "!!!"], { messages: [], knowledge: [] }), []);
    const points = searchActivityInputs(["Ship", "ship", "price"], { messages: [{ id: "a" }], knowledge: [] });
    assert.equal(points.length, 2);
    assert.equal(points[0]?.searchId, points[1]?.searchId);
    assert.equal(points[0]?.messageHits, 1);
    assert.equal(points[0]?.knowledgeHits, 0);
    assert.equal(points[1]?.keyword, "price");
  });

  it("ignores a telemetry failure", async () => {
    await recordChatActivity({
      async database() {
        throw new Error("down");
      },
      async telemetry() {
        throw new Error("down");
      },
    }, [{ event: "open", path: "/", locale: "en" }]);
  });

  it("reads a long quiet report without one telemetry query per date", async () => {
    const opened = await openDatabase();
    const telemetry = await openDuckDBTelemetry(join(opened.directory, "telemetry.duckdb"));
    try {
      await createCmsSiteService(opened.database).create({
        defaultLocale: "en", supportedLocales: ["en"], defaultCurrency: "usd",
        domains: [{ host: "chat.example", canonicalPolicy: "independent" }],
      });
      let queries = 0;
      const probe = { ...telemetry, query: (...args: Parameters<typeof telemetry.query>) => {
        queries++;
        return telemetry.query(...args);
      } };
      const report = await readChatActivity(opened.database, probe, { from: "2026-05-01", to: "2026-06-16" }, now);
      assert.equal(queries, 1);
      assert.equal(report.series.length, 47);
      assert.equal(report.totals.opens, 0);
    } finally {
      await telemetry.close();
      await opened.close();
    }
  });

  it("closes a day from telemetry and stored chats, then serves that rollup", async () => {
    assert.equal(chatActivityRollupClock("2026-06-01T00:00:00.000Z", now).toISOString(), now.toISOString());
    const opened = await openDatabase();
    const telemetry = await openDuckDBTelemetry(join(opened.directory, "telemetry.duckdb"));
    try {
      await createCmsSiteService(opened.database).create({
        defaultLocale: "en",
        supportedLocales: ["en", "zh"],
        defaultCurrency: "usd",
        domains: [{ host: "chat.example", canonicalPolicy: "independent" }],
      });
      const source: ChatActivitySource = {
        database: async () => opened.database,
        telemetry: async () => telemetry,
      };
      const cardId = "22222222-2222-4222-8222-222222222222";
      const at = past.toISOString();
      await opened.database.prepare(
        "insert into chat_library (id, remark, prompt, keywords, kind, message_type, content_json, created_at, updated_at) values (?, '', '', ',pricing,', 'message', 'text', '\"hi\"', ?, ?)",
      ).bind(cardId, at, at).run();
      const conversationId = crypto.randomUUID();
      await opened.database.prepare(
        "insert into chat_conversations (id, token_hash, locale, page_path, created_at, updated_at) values (?, ?, 'en', '/', ?, ?)",
      ).bind(conversationId, "a".repeat(64), at, at).run();
      await opened.database.prepare(
        "insert into chat_messages (id, conversation_id, turn_id, seq, role, kind, content, card_json, created_at) values (?, ?, ?, 1, 'user', 'text', 'hello', '', ?)",
      ).bind(crypto.randomUUID(), conversationId, crypto.randomUUID(), at).run();
      const emptySearch = crypto.randomUUID();
      await recordChatActivity(source, [
        { event: "open", path: "/pricing", locale: "en" },
        { event: "open", path: "/pricing", locale: "en" },
        { event: "open", path: "/about", locale: "zh" },
        { event: "card", messageId: cardId, messageType: "text" },
        { event: "submission", messageId: cardId, messageType: "form" },
        { event: "failure", path: "/pricing", locale: "en" },
        ...["ship", "price", "hours"].map((keyword) => ({
          event: "search" as const,
          keyword,
          searchId: emptySearch,
          messageHits: 0,
          knowledgeHits: 0,
        })),
        ...Array.from({ length: 21 }, (_, index) => ({
          event: "search" as const,
          keyword: `k${String(index + 1).padStart(2, "0")}`,
          searchId: crypto.randomUUID(),
          messageHits: 1,
          knowledgeHits: 0,
        })),
      ], past);
      await recordChatActivity(source, [{ event: "open", path: "/", locale: "en" }], now);
      await closeChatActivityPeriods(opened.database, telemetry, now);
      const closed = await opened.database.prepare(
        "select opens, conversations, questions, cards, submissions, searches, empty_searches, failures, final, sampled from chat_rollups where period_start = '2026-06-14' and dimension_type = 'site'",
      ).first<{
        opens: number;
        conversations: number;
        questions: number;
        cards: number;
        submissions: number;
        searches: number;
        empty_searches: number;
        failures: number;
        final: number;
        sampled: number;
      }>();
      assert.equal(closed?.opens, 3);
      assert.equal(closed?.conversations, 1);
      assert.equal(closed?.questions, 1);
      assert.equal(closed?.cards, 1);
      assert.equal(closed?.submissions, 1);
      assert.equal(closed?.searches, 22);
      assert.equal(closed?.empty_searches, 1);
      assert.equal(closed?.failures, 1);
      assert.equal(closed?.final, 1);
      assert.equal(closed?.sampled, 0);
      const today = await opened.database.prepare(
        "select opens, final from chat_rollups where period_start = '2026-06-15' and dimension_type = 'site'",
      ).first<{ opens: number; final: number }>();
      assert.equal(today?.opens, 1);
      assert.equal(today?.final, 0);
      const emptyLive = { ...telemetry, async query() { return { rows: [], sampled: false, accuracy: "exact" as const }; } };
      const onlyToday = { from: "2026-06-15", to: "2026-06-15" };
      const emptyReport = await readChatActivity(opened.database, emptyLive, onlyToday, now);
      assert.equal(emptyReport.unavailable, false);
      assert.equal(emptyReport.totals.opens, 0);
      assert.deepEqual(emptyReport.pages, []);
      const failedLive = { ...telemetry, async query() { return { rows: [], sampled: false, accuracy: "exact" as const, unavailable: "query failed" }; } };
      const failedReport = await readChatActivity(opened.database, failedLive, onlyToday, now);
      assert.equal(failedReport.unavailable, true);
      assert.equal(failedReport.totals.opens, 1);

      const skipped = await opened.database.prepare(
        "select count(*) as count from chat_rollups where period_start = '2026-06-13'",
      ).first<{ count: number }>();
      assert.equal(skipped?.count, 0);
      const keywords = await opened.database.prepare(
        "select dimension_key, searches from chat_rollups where period_start = '2026-06-14' and dimension_type = 'keyword'",
      ).all<{ dimension_key: string; searches: number }>();
      const keywordRows = new Map((keywords.results ?? []).map((row) => [row.dimension_key, row.searches]));
      assert.equal(keywordRows.get("k19"), 1);
      assert.equal(keywordRows.has("k20"), false);
      assert.equal(keywordRows.get("__other__"), 4);
      await opened.database.prepare(
        "update chat_rollups set opens = 99 where period_start = '2026-06-14' and dimension_type = 'site'",
      ).run();
      const report = await readChatActivity(opened.database, telemetry, { from: "2026-06-14", to: "2026-06-15" }, now);
      assert.equal(report.scope, "mixed");
      assert.equal(report.sampled, false);
      assert.equal(report.series.find((row) => row.day === "2026-06-14")?.opens, 99);
      assert.equal(report.series.find((row) => row.day === "2026-06-15")?.opens, 1);
      assert.equal(report.totals.opens, 100);
      assert.equal(report.totals.conversations, 1);
      assert.equal(report.totals.questions, 1);
      assert.equal(report.cards[0]?.label, "pricing");
      assert.equal(report.cards[0]?.count, 1);
      const outside = "2026-06-13T12:00:00.000Z";
      await opened.database.prepare(
        "insert into chat_conversations (id, token_hash, locale, page_path, mark, created_at, updated_at) values (?, ?, 'en', '/', 'useful', ?, ?)",
      ).bind(crypto.randomUUID(), "b".repeat(64), outside, outside).run();
      await opened.database.prepare(
        "insert into chat_submissions (id, conversation_id, record_id, message_id, kind, payload_json, mark, created_at) values (?, ?, ?, ?, 'form', '{}', 'spam', ?)",
      ).bind(crypto.randomUUID(), conversationId, crypto.randomUUID(), cardId, at).run();
      await opened.database.prepare(
        "insert into chat_submissions (id, conversation_id, record_id, message_id, kind, payload_json, mark, created_at) values (?, ?, ?, ?, 'form', '{}', 'useful', ?)",
      ).bind(crypto.randomUUID(), conversationId, crypto.randomUUID(), crypto.randomUUID(), outside).run();
      const marked = await readChatActivity(opened.database, telemetry, { from: "2026-06-14", to: "2026-06-15" }, now);
      assert.deepEqual(marked.conversationMarks, { pending: 1, useful: 0, spam: 0 });
      assert.deepEqual(marked.submissionMarks, { pending: 0, useful: 0, spam: 1 });
      await opened.database.prepare("update chat_conversations set mark = 'useful' where id = ?").bind(conversationId).run();
      const reviewed = await readChatActivity(opened.database, telemetry, { from: "2026-06-14", to: "2026-06-15" }, now);
      assert.deepEqual(reviewed.conversationMarks, { pending: 0, useful: 1, spam: 0 });
      assert.equal(reviewed.totals.conversations, 1);
    } finally {
      await telemetry.close();
      await opened.close();
    }
  });
});

async function openDatabase() {
  const directory = await mkdtemp(join(tmpdir(), "sitenera-chat-activity-"));
  const Sqlite = await loadSqliteConstructor();
  const database = createSqliteDatabase(join(directory, "chat.sqlite"), Sqlite);
  database.execute(renderSqlSchema([...cmsTables, translationSourceIntentTable, ...configTables, ...chatTables]));
  return {
    directory,
    database: database as Database,
    async close() {
      database.close();
      await rm(directory, { recursive: true, force: true });
    },
  };
}
