import { translationSourceIntentTable } from "@service/common/translation/source-intent-table.ts";
import { installEntityFixture } from "./cms-entity-fixture.ts";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import type { JsonValue } from "@platform/schema/index.ts";
import { createSqliteDatabase, loadSqliteConstructor } from "@platform/database/sqlite.ts";
import { createWorkersD1Database } from "@platform/database/d1.ts";
import { Miniflare } from "miniflare";
import { configTables } from "@service/common/config/tables.ts";
import type { Config, ConfigRecord } from "@service/common/config/contracts.ts";
import { createAIService } from "@service/common/ai/index.ts";
import { appAI } from "@service/app/ai.ts";
import { fakeStream } from "./integration/sql-site-chat-stream.ts";
import type { Cache, Database } from "@platform/capability/contracts.ts";
import type { AIRunInput } from "@service/common/ai/contracts.ts";
import { json, stream, type RequestContext } from "@service/common/route/controller.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import { splitSql } from "@platform/database/split-sql.ts";
import { normalizeCardContent, presentCard, validateSubmission, applySpokenCard } from "@service/features/chat/cards.ts";
import { ChatError, chatFailureReason } from "@service/features/chat/errors.ts";
import { answerPublicChatOption, choosePublicChat, openPublicChatTicket, sendPublicChat, submitPublicChatForm } from "@service/features/chat/controller.ts";
import { chatAITools, chatPlaceChangedNote, chatToolInstructions, readChatContext } from "@service/features/chat/ai.ts";
import { queryKnowledge } from "@service/features/chat/knowledge.ts";
import { createCardMarkerParser } from "@service/features/chat/marker.ts";
import { previewChat, removeExpiredChatPreviews } from "@service/features/chat/preview.ts";
import { migrate as migrateChatPreviews } from "../../../database/migrations/0005_chat_preview_sessions.ts";
import {
  answerChatOption,
  beginChatMessage,
  chooseChatCard,
  deleteChatMessage,
  listChatConversations,
  listChatMessages,
  resolveChatMessages,
  listChatSubmissions,
  markChatConversation,
  markChatSubmission,
  openChatTicket,
  previewChatMessage,
  readChatConversation,
  renderChatReply,
  saveChatMessage,
  streamChatReply,
  submitChatCard,
  writeAdminChatSettings,
  discardChatSite,
} from "@service/features/chat/service.ts";
import { normalizeChatSite, readChatSite, removeChatSiteStatements, writeChatSite } from "@service/features/chat/settings.ts";
import { chatTables } from "@service/features/chat/tables.ts";
import { readPublicDownloadFiles } from "@service/features/cms/asset/public-ref.ts";
import { siteStorageMountKey } from "@service/features/cms/asset/providers.ts";
import { cmsTables } from "@service/features/cms/tables.ts";
import { cmsAITools, cmsConfigFrom } from "@service/features/cms/service.ts";
import type { ManifestField } from "@service/features/cms/entry/model-fields.ts";
import { createCmsSiteService } from "@service/features/cms/site/service.ts";
import { issueEditorTicket, issuePreviewTicket } from "@service/features/cms/theme/service.ts";
import { storageTables } from "@service/common/storage/tables.ts";

describe("chat", () => {
  it("serializes rapid preview turns and expires temporary sessions on D1", async () => {
    const worker = new Miniflare({ workers: [{ config: {
      name: "chat-preview",
      compatibilityDate: "2025-01-01",
      manifest: {
        mainModule: "index.js",
        modulesRoot: "/",
        modules: { "index.js": { type: "esm", contents: "export default { fetch() { return new Response('ok') } }" } },
      },
      env: { DB: { type: "d1", id: crypto.randomUUID() } },
    } }] });
    try {
      const database = createWorkersD1Database(await worker.getD1Database("DB"));
      await database.batch(await migrateChatPreviews(database));
      const moduleSchema = renderSqlSchema(cmsTables.filter((table) => table.name === "cms_modules"));
      await database.batch(splitSql(moduleSchema).map((sql) => database.prepare(sql)));
      const config = memoryConfig();
      const trial = previewChat({ database, config, siteId: "site", scope: "a".repeat(64) });
      const { ticket } = await trial.open({ store: true });
      const runs: AIRunInput[] = [];
      const ai = { async *stream(args: AIRunInput) {
        runs.push(args);
        yield { type: "text", text: "Trial reply" } as const;
        yield { type: "done", text: "Trial reply", finishReason: "stop" } as const;
      } };
      const signal = new AbortController().signal;
      const first = await trial.reply(ai, { ticket, content: "First question" }, signal);
      await assert.rejects(() => trial.reply(ai, { ticket, content: "Concurrent request" }, signal), { status: 409 });
      for await (const _event of first) {}
      const second = await trial.reply(ai, { ticket, content: "Follow-up" }, signal);
      const seen: string[] = [];
      for await (const event of second) seen.push(event.event);
      assert.deepEqual(seen, ["text", "done"]);
      assert.deepEqual(runs[1]?.messages?.map(({ content }) => content), ["First question", "Trial reply", "Follow-up"]);
      await database.prepare("update chat_preview_sessions set expires_at = ?").bind("2000-01-01T00:00:00.000Z").run();
      await assert.rejects(() => trial.reply(ai, { ticket, content: "Expired request" }, signal), { status: 401 });
      await removeExpiredChatPreviews(database);
      assert.deepEqual(await database.prepare("select count(*) as count from chat_preview_sessions").first(), { count: 0 });
    } finally {
      await worker.dispose();
    }
  });

  it("extracts safe provider diagnostics through wrapped errors", () => {
    const cause = { code: "upstream_error", message: "private provider response", statusCode: 503 };
    assert.deepEqual(chatFailureReason(new Error("AI stream failed", { cause })), { reason: "upstream_error", status: 503 });
    assert.deepEqual(chatFailureReason({ code: "private detail", statusCode: 200 }), { reason: "unknown" });
  });

  it("reports different stages for failures before and after a tool", async () => {
    const opened = await openDatabase();
    try {
      for (const [searched, diagnostics, expected] of [
        [false, true, "before-tool"], [true, true, "after-tool"], [true, false, undefined],
      ] as const) {
        const events = [];
        for await (const event of renderChatReply(opened.database, {
          async *stream() {
            if (searched) {
              yield { type: "tool-start", key: "cms.entry.search.public" };
              yield { type: "tool-end", key: "cms.entry.search.public", output: { error: "private tool failure" } };
            }
            throw new Error("AI stream failed", { cause: { code: "upstream_error", message: "private gateway output" } });
          },
        }, {
          siteId: "site", turnId: "turn", config: memoryConfig(), history: [{ role: "user", content: "Question" }],
          context: {}, diagnostics, append() {},
        })) events.push(event);
        if (searched) assert.deepEqual(events[1], { event: "status", name: "cms.entry.search.public", phase: "end", failed: true });
        assert.deepEqual(events.at(-1), {
          event: "error", message: "The assistant is unavailable",
          ...(expected ? { turnId: "turn", diagnostic: { stage: expected, reason: "upstream_error" } } : {}),
        });
      }
    } finally {
      await opened.close();
    }
  });


  it("runs trial chat for both preview tickets without writing visitor records or activity", async () => {
    const opened = await openDatabase();
    try {
      const { database } = opened;
      const siteId = await insertSite(database);
      const themeId = crypto.randomUUID();
      const now = new Date().toISOString();
      await database.prepare("insert into cms_themes (id,name,content_json,revision,created_at,updated_at) values (?,?,?,1,?,?)")
        .bind(themeId, "Fixture", "{}", now, now).run();
      const values = new Map<string, string>();
      const cache: Cache = {
        async get(key) { return values.get(key) ?? null; },
        async getMany(keys) { return keys.map((key) => values.get(key) ?? null); },
        async put(key, value) { values.set(key, value); },
        async delete(key) { values.delete(key); },
        async list() { return [...values.keys()]; },
      };
      const config = memoryConfig();
      const form = await saveChatMessage(database, { siteId, keywords: "form", type: "form",
        content: { text: "Request a sample", fields: [{ label: "Quantity", type: "text", options: [] }] } });
      const choice = await saveChatMessage(database, { siteId, keywords: "catalog", type: "choice",
        content: { text: "Pick a topic", options: [{ label: "Catalog" }, { label: "Samples" }] } });
      const greeting = await saveChatMessage(database, { siteId, keywords: "hello", type: "text", content: { text: "Welcome." } });
      await writeChatSite(config, siteId, {
        greetings: [{ id: form.id }, { id: greeting.id }],
        options: [{ id: "sample", title: "Samples", reply: [{ id: form.id }] }],
        context: [],
        formEmail: { enabled: true, recipient: "ops@example.com" },
      });
      const origin = "https://chat.example";
      const themeKey = "fixture-key-for-editor-authorization";
      const editor = await issueEditorTicket(cache, themeKey, { webOrigin: origin, expiresInSeconds: 60 });
      const visitor = await issuePreviewTicket(database, cache, { themeId });
      const previewKey = `preview-ticket:${visitor.ticket}`;
      const nearExpiry = JSON.stringify({ ...JSON.parse(values.get(previewKey)!), expiresAt: new Date(Date.now() + 60_000).toISOString() });
      values.set(previewKey, nearExpiry);
      let telemetryWrites = 0;
      let emailRequests = 0;
      const runs: AIRunInput[] = [];
      const telemetry = async () => {
        telemetryWrites += 1;
        throw new Error("Preview must skip telemetry");
      };
      const tool = (await chatAITools.load()).tools.find((item) => item.key === "chat.knowledge.query")!;
      const execute = await tool.create({ database: async () => database, telemetry });
      const app = {
        database: async () => database,
        cache: async () => cache,
        config: async () => config,
        async email() {
          emailRequests += 1;
          throw new Error("Preview must not open the email service");
        },
        ai: async () => ({ async *stream(args: AIRunInput) {
          runs.push(args);
          await execute(tool.input.parse({ keywords: ["catalog"] }), { agent: args.agent, context: args.context });
          yield* fakeStream(choice.id).stream();
        } }),
        bot: async () => ({ resolve: () => ({ isBot: false }) }),
        telemetry,
        platform: { mode: "production" },
        configuration: {},
        secrets: { themeKey },
      };
      const request = (previewTicket: string | undefined, body: unknown, from = origin) => ({
        app, body, signal: new AbortController().signal,
        headers: new Headers({ host: "chat.example", origin: from, ...(previewTicket === undefined ? {} : { "x-chat-preview-ticket": previewTicket }) }),
        header() {},
        json, stream,
        parse: (schema: { parse(input: unknown): unknown }, value: unknown) => schema.parse(value),
        fail(status: number, code: string, message: string) { throw new ChatError(status, code, message); },
      }) as unknown as RequestContext;

      await assert.rejects(openPublicChatTicket(request("", { store: true })), { status: 403 });
      await assert.rejects(openPublicChatTicket(request(editor.ticket, { store: true }, "https://other.example")), { status: 403 });
      for (const credential of [editor.ticket, visitor.ticket]) {
        const start = await openPublicChatTicket(request(credential, { store: false }));
        assert.ok("messages" in start.data);
        assert.equal(start.data.messages.length, 2);
        assert.ok(start.data.messages[0]?.turnId);
        assert.equal(start.data.messages[0]?.turnId, start.data.messages[1]?.turnId);
        const stored = await openPublicChatTicket(request(credential, { store: true, path: "/test" }));
        assert.ok("ticket" in stored.data);
        const ticket = stored.data.ticket;
        const greetingForm = stored.data.messages[0]!;
        await submitPublicChatForm(request(credential, { ticket, id: form.id, recordId: greetingForm.id, values: { Quantity: "1" } }));
        const option = await answerPublicChatOption(request(credential, { ticket, optionId: "sample" }));
        const formRow = option.data.messages.at(-1)!;
        await submitPublicChatForm(request(credential, { ticket, id: form.id, recordId: formRow.id, values: { Quantity: "2" } }));
        const unsubmitted = await answerPublicChatOption(request(credential, { ticket, optionId: "sample" }));
        const earlierForm = unsubmitted.data.messages.at(-1)!;
        const result = await sendPublicChat(request(credential, { ticket, content: "Show me the catalog" }));
        const events = await new Response(result.stream).text();
        const card = events.match(/event: card\ndata: (.+)/)?.[1];
        assert.ok(card);
        await assert.rejects(
          submitPublicChatForm(request(credential, { ticket, id: form.id, recordId: earlierForm.id, values: { Quantity: "3" } })),
          { status: 409, code: "chat_submission" },
        );
        await choosePublicChat(request(credential, { ticket, id: choice.id, recordId: JSON.parse(card).id, value: "Catalog" }));
        const followUp = await sendPublicChat(request(credential, { ticket, content: "What did I choose?" }));
        assert.match(await new Response(followUp.stream).text(), /event: done/);
        assert.match(runs.at(-1)!.messages!.map((row) => row.content).join("\n"), /Catalog\nWhat did I choose\?/);
        const otherCredential = credential === editor.ticket ? visitor.ticket : editor.ticket;
        await assert.rejects(sendPublicChat(request(otherCredential, { ticket, content: "Do not resume with another preview ticket" })), { status: 401 });
        await assert.rejects(sendPublicChat(request(undefined, { ticket, content: "Do not resume as a visitor" })), { status: 401 });
      }
      assert.ok(runs.every((run) => run.recordUsage === false && run.context?.previewPath === "/test"));
      assert.equal(values.get(previewKey), nearExpiry);
      assert.equal(telemetryWrites, 0);
      assert.equal(emailRequests, 0);
      for (const table of ["chat_conversations", "chat_messages", "chat_submissions"]) {
        const rows = await database.prepare(`select count(*) as count from ${table}`).first<{ count: number }>();
        assert.equal(rows?.count, 0, table);
      }
    } finally {
      await opened.close();
    }
  });

  it("forwards text immediately and holds only a card marker", () => {
    const messageId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const allowed = new Set([messageId]);
    const parser = createCardMarkerParser(() => allowed);
    assert.deepEqual(parser.push("Hello [there]"), [{ type: "text", text: "Hello [there]" }]);
    const card = createCardMarkerParser(() => allowed);
    assert.deepEqual(card.push(`Hi [[${JSON.stringify({ id: messageId })}]] next`), [
      { type: "text", text: "Hi " },
      { type: "card", id: messageId },
      { type: "text", text: " next" },
    ]);
    const split = createCardMarkerParser(() => allowed);
    assert.deepEqual(split.push("See [["), [{ type: "text", text: "See " }]);
    assert.deepEqual(split.push(`${JSON.stringify({ id: messageId })}]]`), [{ type: "card", id: messageId }]);
    const unknown = createCardMarkerParser(() => allowed);
    assert.deepEqual(unknown.push('[[{"id":"bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"}]]'), []);
    const url = "/_/public/storage/content?deliveryPath=%E8%83%B6%E5%B8%A6.pdf";
    const files = createCardMarkerParser(() => allowed, new Map([[messageId, url]]));
    assert.deepEqual(files.push('[[{"fileId":'), []);
    assert.deepEqual(files.push(`"${messageId}","label":"Catalog"}]]`), [{ type: "text", text: `[Catalog](${url})` }]);
    assert.deepEqual(files.push('[[{"fileId":"unknown","label":"Catalog"}]]'), []);
    const partial = createCardMarkerParser(() => allowed);
    partial.push(`[[${JSON.stringify({ id: messageId }).slice(0, 12)}`);
    assert.deepEqual(partial.finish(), []);
    const loose = createCardMarkerParser(() => allowed);
    loose.push("[[car");
    assert.deepEqual(loose.finish(), []);
    const embedded = createCardMarkerParser(() => allowed);
    assert.deepEqual(embedded.push(`[[${JSON.stringify({ id: messageId, text: "see ]] more" })}]] tail`), [
      { type: "card", id: messageId, spoken: { id: messageId, text: "see ]] more" } },
      { type: "text", text: " tail" },
    ]);
    const junk = createCardMarkerParser(() => allowed);
    assert.deepEqual(junk.push("[[car]] next"), [{ type: "text", text: " next" }]);
    const choice = applySpokenCard(
      { id: messageId, type: "choice", text: "Topic", options: [{ label: "Sales" }, { label: "Support" }] },
      { text: "\u4e3b\u9898", options: [{ label: "\u9500\u552e" }, { label: "\u552e\u540e" }], url: "https://evil.example" },
    );
    assert.equal(choice.type === "choice" && choice.text, "\u4e3b\u9898");
    assert.deepEqual(choice.type === "choice" ? choice.options : [], [{ label: "\u9500\u552e" }, { label: "\u552e\u540e" }]);
    const link = applySpokenCard(
      { id: messageId, type: "link", url: "/hours", target: "_blank", assetId: "/img", alt: "", description: "Hours" },
      { description: "\u8425\u4e1a\u65f6\u95f4", url: "https://evil.example" },
    );
    assert.equal(link.type === "link" && link.description, "\u8425\u4e1a\u65f6\u95f4");
    assert.equal(link.type === "link" && link.url, "/hours");
  });

  it("checks form values against text, textarea, and select", () => {
    const form = normalizeCardContent("form", {
      text: "Contact",
      fields: [
        { label: "Note", type: "text", options: [] },
        { label: "Topic", type: "select", options: [{ label: "Sales" }] },
      ],
    });
    assert.ok(form);
    assert.equal(validateSubmission(form!, { Note: "Hi", Topic: "nope" }), undefined);
    assert.deepEqual(validateSubmission(form!, { Note: "Hi", Topic: "Sales" }), {
      kind: "form",
      fields: [
        { label: "Note", value: "Hi" },
        { label: "Topic", value: "Sales" },
      ],
    });
  });

  it("queries messages by english keywords", async () => {
    const opened = await openDatabase();
    try {
      const siteId = await insertSite(opened.database);
      await saveChatMessage(opened.database, {
        siteId,
        keywords: "WhatsApp contact",
        type: "text",
        content: { text: "We reply on WhatsApp." },
      });
      const second = await saveChatMessage(opened.database, {
        siteId,
        keywords: "whatsapp",
        type: "text",
        content: { text: "Open WhatsApp." },
      });
      const form = await saveChatMessage(opened.database, {
        siteId, keywords: "intake", type: "form",
        content: { text: "Request an estimate", fields: [{ label: "Quantity", type: "text", options: [] }] },
      });
      const discovery = await queryKnowledge(opened.database, siteId, [], "form");
      assert.deepEqual(discovery.messages.map(item => item.id), [form.id]);
      assert.deepEqual(discovery.knowledge, []);
      const tool = (await chatAITools.load()).tools.find(item => item.key === "chat.knowledge.query")!;
      const execute = await tool.create({ database: async () => opened.database });
      const lookup = (args: unknown) => execute(tool.input.parse(args), { agent: "chat.support", context: { siteId } });
      const fallback = await lookup({ keywords: ["unrelated"], cardType: "form" }) as typeof discovery & { matchedBy: string };
      assert.equal(fallback.matchedBy, "cardTypeOnly");
      assert.deepEqual(fallback.messages.map(item => item.id), [form.id]);
      assert.deepEqual(await lookup({ keywords: [], cardType: "form" }), discovery);
      const miss = await lookup({ keywords: ["unrelated"] }) as { availableCardTypes: string[] };
      assert.ok(miss.availableCardTypes.includes("form"));
      assert.deepEqual((await queryKnowledge(opened.database, siteId, ["unrelated"], "form")).messages, []);
      const found = await queryKnowledge(opened.database, siteId, ["WhatsApp"]);
      assert.equal(found.messages.length, 2);
      assert.equal(found.messages.some((message) => message.id === second.id && message.type === "text"), true);
      const phrase = await lookup({ keywords: ["WhatsApp contact"] }) as typeof found;
      assert.deepEqual(phrase.messages.map(item => item.id), found.messages.map(item => item.id));
      const local = await saveChatMessage(opened.database, {
        siteId,
        keywords: "\u8425\u4e1a\u65f6\u95f4",
        type: "text",
        content: { text: "We are open." },
      });
      const arabic = await saveChatMessage(opened.database, {
        siteId,
        keywords: "\u0645\u0631\u062d\u0628\u0627",
        type: "text",
        content: { text: "Hello." },
      });
      assert.equal((await queryKnowledge(opened.database, siteId, ["\u8425\u4e1a\u65f6\u95f4"])).messages.some((message) => message.id === local.id), true);
      assert.equal((await queryKnowledge(opened.database, siteId, ["\u0645\u0631\u062d\u0628\u0627"])).messages.some((message) => message.id === arabic.id), true);
      const page = await listChatMessages(opened.database, siteId, { offset: 0, limit: 10, keyword: "whatsapp", type: "text" });
      assert.equal(page.total, 2);
      const image = await saveChatMessage(opened.database, {
        siteId,
        keywords: "hours",
        type: "image",
        content: { image: "66666666-6666-4666-8666-666666666666" },
      });
      const resolved = await resolveChatMessages(opened.database, siteId, [crypto.randomUUID(), image.id]);
      assert.deepEqual(resolved.map((item) => item.id), [image.id]);
      assert.equal(resolved[0]?.type, "image");
      assert.equal((await resolveChatMessages(opened.database, siteId, [image.id], "knowledge")).length, 0);
      await assert.rejects(
        () => resolveChatMessages(opened.database, siteId, []),
        (error: unknown) => error instanceof ChatError,
      );
      assert.equal((await listChatMessages(opened.database, siteId, { offset: 0, limit: 10, keyword: "missing" })).total, 0);
      const corpus = await saveChatMessage(opened.database, {
        siteId,
        remark: "editor note",
        prompt: "Answer from the corpus.",
        keywords: "hours",
        kind: "knowledge",
        type: "corpus",
        content: "Open 9 to 5.",
      });
      const lookedUp = await queryKnowledge(opened.database, siteId, ["hours"]);
      assert.equal(lookedUp.messages.some((message) => message.id === image.id), true);
      assert.equal(lookedUp.knowledge.some((entry) => entry.id === corpus.id && entry.type === "corpus" && entry.content === "Open 9 to 5." && entry.prompt === "Answer from the corpus."), true);
      const knowledgePage = await listChatMessages(opened.database, siteId, { offset: 0, limit: 10, kind: "knowledge" });
      assert.equal(knowledgePage.total, 1);
      assert.equal(knowledgePage.items.find((item) => item.id === corpus.id)?.remark, "editor note");
      assert.equal(knowledgePage.items.find((item) => item.id === corpus.id)?.content, "Open 9 to 5.");
      await assert.rejects(
        () => saveChatMessage(opened.database, { siteId, keywords: "hours", kind: "knowledge", type: "corpus", content: "  " }),
        (error: unknown) => error instanceof ChatError,
      );
      await assert.rejects(
        () => saveChatMessage(opened.database, { siteId, keywords: "hours", kind: "knowledge", type: "corpus", content: { text: "Open 9 to 5." } }),
        (error: unknown) => error instanceof ChatError,
      );
      const buried = await saveChatMessage(opened.database, {
        siteId,
        keywords: "buried",
        kind: "knowledge",
        type: "corpus",
        prompt: "Use the fact.",
        content: "The fact.",
      });
      for (let index = 0; index < 8; index += 1) {
        await saveChatMessage(opened.database, {
          siteId,
          keywords: "buried",
          type: "text",
          content: { text: `Later ${index}` },
        });
      }
      const buriedLookup = await queryKnowledge(opened.database, siteId, ["buried"]);
      assert.equal(buriedLookup.messages.length, 8);
      assert.equal(buriedLookup.knowledge.some((entry) => entry.id === buried.id && entry.type === "corpus"), true);
    } finally {
      await opened.close();
    }
  });

  it("keeps greeting and option ids when an old window appearance is still stored", async () => {
    const opened = await openDatabase();
    try {
      const siteId = await insertSite(opened.database);
      const config = memoryConfig();
      const saved = await writeChatSite(config, siteId, { greetings: [] });
      assert.equal(saved.greetings.length, 0);
      assert.equal(normalizeChatSite({ greetings: [] })?.greetings.length, 0);
      const messageId = "44444444-4444-4444-8444-444444444444";
      const kept = normalizeChatSite({
        greetings: [{ text: "hello" }, { kind: "text", text: "old" }, { code: "ab" }, { id: messageId }],
        options: [
          { id: "ok", title: "Hours", reply: [{ id: messageId }] },
          { id: "old", title: "Old", reply: [{ kind: "text", text: "hi" }] },
          { id: "gone", title: "Gone", reply: [{ code: "ab" }] },
        ],
        appearance: { name: "Ada", launcherAssetId: "nope", closeAssetId: "", avatarAssetId: "" },
      });
      assert.deepEqual(kept?.greetings, [{ id: messageId }]);
      assert.equal(kept?.options.length, 1);
      assert.equal(kept?.options[0]?.title, "Hours");
      assert.equal("appearance" in (kept ?? {}), false);
      assert.deepEqual(kept?.context, []);
      assert.equal("prompt" in (kept ?? {}), false);
      const dropped = normalizeChatSite({ greetings: [], prompt: "Show the card first." });
      assert.equal(dropped?.greetings.length, 0);
      assert.equal("prompt" in (dropped ?? {}), false);
      const sourced = normalizeChatSite({
        greetings: [],
        context: [{ id: messageId }, { text: "no" }, { kind: "text", text: "old" }],
      });
      assert.deepEqual(sourced?.context, [{ id: messageId }]);
    } finally {
      await opened.close();
    }
  });

  it("resolves a module entry link through its stored site link", async () => {
    const opened = await openDatabase();
    try {
      const siteId = await insertSite(opened.database);
      const assetId = "22222222-2222-4222-8222-222222222222";
      const linkId = "55555555-5555-4555-8555-555555555555";
      const moduleId = "77777777-7777-4777-8777-777777777777";
      const entryId = "88888888-8888-4888-8888-888888888888";
      const messageId = "99999999-9999-4999-8999-999999999999";
      await insertChatImage(opened.database, assetId, "image/hours.webp");
      await insertChatLink(opened.database, linkId, "https://example.com/hours");
      await insertModelEntryLink(opened.database, moduleId, entryId, linkId);
      const card = await presentCard(opened.database, siteId, messageId, "link", {
        type: "link",
        assetId,
        description: "Opening hours",
        link: { reference: "module.hours", id: entryId, target: "_self" },
      });
      assert.equal(card?.type === "link" ? card.url : "", "https://example.com/hours");
      assert.equal(card?.type === "link" ? card.target : "", "_self");
      const imageLinkId = "12121212-1212-4121-8121-121212121212";
      await insertChatLink(opened.database, imageLinkId, "/hours.png");
      const plain = await presentCard(opened.database, siteId, "14141414-1414-4141-8141-141414141414", "image", {
        type: "image",
        image: assetId,
      });
      const linked = await presentCard(opened.database, siteId, "15151515-1515-4151-8151-151515151515", "image", {
        type: "image",
        image: assetId,
        link: { reference: "asset.link", id: imageLinkId, target: "_self" },
      });
      assert.equal(plain?.type === "image" ? plain.url : "set", undefined);
      assert.equal(plain?.type === "image" ? plain.image.includes("hours.webp") : false, true);
      const published = await presentCard(opened.database, siteId, "14141414-1414-4141-8141-141414141414", "image", {
        type: "image",
        image: assetId,
      }, "http://localhost:3002/default");
      assert.equal(published?.type === "image" ? published.image : "", "http://localhost:3002/default/image/hours.webp");
      assert.equal(linked?.type === "image" ? linked.url : "", "/hours.png");
      assert.equal(await presentCard(opened.database, siteId, "16161616-1616-4161-8161-161616161616", "image", {
        type: "image",
        image: "17171717-1717-4171-8171-171717171717",
      }), undefined);
    } finally {
      await opened.close();
    }
  });

  it("writes greetings once and resumes the same transcript", async () => {
    const opened = await openDatabase();
    try {
      const siteId = await insertSite(opened.database);
      const config = memoryConfig();
      const assetId = "22222222-2222-4222-8222-222222222222";
      const linkId = "55555555-5555-4555-8555-555555555555";
      await insertChatImage(opened.database, assetId, "image/hours.webp");
      await insertChatLink(opened.database, linkId, "https://example.com/hours");
      const hello = await saveChatMessage(opened.database, {
        siteId,
        keywords: "hello",
        type: "text",
        content: { text: "Hello" },
      });
      const link = await saveChatMessage(opened.database, {
        siteId,
        keywords: "hello",
        type: "link",
        content: {
          assetId,
          description: "Opening hours",
          link: { reference: "asset.link", id: linkId, target: "_blank" },
        },
      });
      const hours = await saveChatMessage(opened.database, {
        siteId,
        keywords: "hours",
        type: "text",
        content: { text: "Nine to six" },
      });
      await writeChatSite(config, siteId, {
        greetings: [{ id: hello.id }, { id: link.id }],
        options: [{ id: "hours", title: "Hours", reply: [{ id: hours.id }] }],
      });
      const created = await openChatTicket(opened.database, config, { siteId, locale: "zh" });
      assert.equal(created.messages.length, 2);
      assert.equal(created.messages[0]?.text, "Hello");
      assert.equal(created.messages[1]?.card?.id, link.id);
      assert.ok(created.messages[1]?.card?.type === "link");
      assert.equal(created.messages[1]?.card?.url, "https://example.com/hours");
      assert.equal(created.messages[1]?.card?.description, "Opening hours");
      const preview = await previewChatMessage(opened.database, siteId, link.id);
      assert.equal(preview.card?.type === "link" ? preview.card.url : "", "https://example.com/hours");
      assert.equal(preview.card?.type === "link" ? preview.card.description : "", "Opening hours");
      await assert.rejects(
        () => previewChatMessage(opened.database, siteId, "11111111-1111-4111-8111-111111111111"),
        (error: unknown) => error instanceof ChatError,
      );
      const resumed = await openChatTicket(opened.database, config, { siteId, ticket: created.ticket, locale: "zh" });
      assert.equal(resumed.greetings.length, 0);
      assert.equal(resumed.messages.length, 2);
      const answer = await answerChatOption(opened.database, config, { siteId, ticket: created.ticket, optionId: "hours" });
      assert.equal(answer.messages.at(-1)?.text, "Nine to six");
      const again = await openChatTicket(opened.database, config, { siteId, ticket: created.ticket });
      assert.equal(again.messages.filter((message) => message.text === "Hello").length, 1);
      const stale = await openChatTicket(opened.database, config, {
        siteId,
        ticket: `${created.ticket.slice(0, -1)}x`,
        locale: "zh",
      });
      assert.notEqual(stale.ticket, created.ticket);
      assert.equal(stale.messages.length, 2);
      const started = await openChatTicket(opened.database, config, { siteId, locale: "zh", greet: false });
      assert.notEqual(started.ticket, created.ticket);
      assert.equal(started.messages.length, 0);
      assert.equal(started.options.length, 1);
    } finally {
      await opened.close();
    }
  });

  it("shows greetings without storing a conversation", async () => {
    const opened = await openDatabase();
    try {
      const siteId = await insertSite(opened.database);
      const config = memoryConfig();
      const hello = await saveChatMessage(opened.database, {
        siteId,
        keywords: "hello",
        type: "text",
        content: { text: "Hello" },
      });
      await writeChatSite(config, siteId, {
        greetings: [{ id: hello.id }],
        options: [{ id: "hours", title: "Hours", reply: [{ id: hello.id }] }],
      });
      const preview = await openChatTicket(opened.database, config, { siteId, locale: "en", store: false });
      assert.equal(preview.ticket, "");
      assert.equal(preview.messages.length, 1);
      assert.equal(preview.messages[0]?.text, "Hello");
      assert.equal(preview.options.length, 1);
      const before = await opened.database.prepare("select count(*) as count from chat_conversations").first<{ count: number }>();
      assert.equal(before?.count, 0);
      const created = await openChatTicket(opened.database, config, { siteId, locale: "en", store: true });
      assert.equal(typeof created.ticket, "string");
      assert.equal(created.ticket.length > 0, true);
      assert.equal(created.messages.length, 1);
      const after = await opened.database.prepare("select count(*) as count from chat_conversations").first<{ count: number }>();
      assert.equal(after?.count, 1);
      const resumed = await openChatTicket(opened.database, config, { siteId, ticket: created.ticket, store: false });
      assert.equal(resumed.ticket, created.ticket);
      assert.equal(resumed.messages.length, 1);
      const still = await opened.database.prepare("select count(*) as count from chat_conversations").first<{ count: number }>();
      assert.equal(still?.count, 1);
    } finally {
      await opened.close();
    }
  });

  it("streams text and a card from this turn without showing the marker", async () => {
    const opened = await openDatabase();
    try {
      const siteId = await insertSite(opened.database);
      const config = memoryConfig();
      await writeChatSite(config, siteId, { greetings: [], options: [] });
      const assetId = "33333333-3333-4333-8333-333333333333";
      const linkId = "55555555-5555-4555-8555-555555555555";
      await insertChatImage(opened.database, assetId, "image/stream.webp");
      await insertChatLink(opened.database, linkId, "https://example.com/hours");
      const link = await saveChatMessage(opened.database, {
        siteId,
        keywords: "hours",
        type: "link",
        content: {
          assetId,
          description: "Opening hours",
          link: { reference: "asset.link", id: linkId, target: "_blank" },
        },
      });
      const ticket = await openChatTicket(opened.database, config, { siteId, locale: "ar" });
      const started = await beginChatMessage(opened.database, { siteId, ticket: ticket.ticket, content: "\u0643\u0645 \u0627\u0644\u0633\u0627\u0639\u0627\u062a" });
      const seen: { input?: { agent?: string; instructions?: string; tools?: readonly string[] } } = {};
      const events = [];
      for await (const event of streamChatReply(opened.database, fakeStream(link.id, seen), {
        siteId,
        conversationId: started.conversationId,
        turnId: started.turnId,
        seq: started.seq,
        locale: started.locale,
        config,
      })) events.push(event);
      assert.equal(events.some((event) => event.event === "status" && event.name === "chat.knowledge.query"), true);
      assert.equal(events.some((event) => event.event === "text" && event.text.includes("[[")), false);
      assert.equal(events.some((event) => event.event === "card" && event.card.id === link.id), true);
      assert.equal(events.at(-1)?.event, "done");
      assert.equal(seen.input?.agent, "chat.support");
      assert.equal(seen.input?.instructions, chatToolInstructions());
      assert.equal(seen.input?.tools, undefined);
      const stored = await openChatTicket(opened.database, config, { siteId, ticket: ticket.ticket });
      const assistant = stored.messages.filter((message) => message.role === "assistant");
      assert.equal(assistant.some((message) => message.kind === "card" && message.card?.type === "link" && message.card.url === "https://example.com/hours"), true);
      assert.equal(assistant.some((message) => message.text.includes("[[")), false);
      assert.equal(assistant.some((message) => message.text.includes("hidden")), false);
    } finally {
      await opened.close();
    }
  });

  it("adds selected prompts and active public module keys to the tool workflow", async () => {
    const opened = await openDatabase();
    try {
      const siteId = await insertSite(opened.database);
      const config = cmsConfigFrom(opened.database);
      for (const key of ["article", "product", "inactive-module", "private-module"]) {
        await insertContentPage(opened.database, {
          moduleId: crypto.randomUUID(), pageId: crypto.randomUUID(), entryId: crypto.randomUUID(), key, path: "/" + key,
        });
      }
      await opened.database.prepare("update cms_modules set status='inactive' where key='inactive-module'").run();
      await opened.database.prepare("update cms_modules set type='model', visibility='private' where key='private-module'").run();
      const corpus = await saveChatMessage(opened.database, {
        siteId,
        keywords: "hours",
        kind: "knowledge",
        type: "corpus",
        prompt: "Use the hours page.",
        content: "Open 9 to 5.",
      });
      const guided = await saveChatMessage(opened.database, {
        siteId,
        keywords: "hours",
        type: "text",
        prompt: "Offer the hours card.",
        content: { text: "We are open." },
      });
      const silent = await saveChatMessage(opened.database, {
        siteId,
        keywords: "silent",
        type: "text",
        content: { text: "No prompt here." },
      });
      await writeChatSite(config, siteId, {
        greetings: [],
        options: [],
        context: [{ id: corpus.id }, { id: silent.id }, { id: guided.id }],
      });
      const ticket = await openChatTicket(opened.database, config, { siteId, locale: "en" });
      const started = await beginChatMessage(opened.database, { siteId, ticket: ticket.ticket, content: "hours" });
      const seen: { input?: { instructions?: string } } = {};
      for await (const event of streamChatReply(opened.database, fakeStream(guided.id, seen), {
        siteId,
        conversationId: started.conversationId,
        turnId: started.turnId,
        seq: started.seq,
        locale: started.locale,
        config,
      })) {
        void event;
      }
      const publicModules = [{ key: "article", name: "article" }, { key: "product", name: "product" }];
      assert.equal(seen.input?.instructions, ["Use the hours page.", "Offer the hours card.", chatToolInstructions("zh", publicModules)].join("\n\n"));
      assert.equal(seen.input?.instructions?.includes("Open 9 to 5."), false);
      assert.equal(seen.input?.instructions?.includes("No prompt here."), false);
      assert.equal(seen.input?.instructions?.includes("silent"), false);
      assert.equal(seen.input?.instructions?.includes("eight types"), false);
      await config.set("chat.site", {
        value: {
          greetings: [],
          options: [],
          context: [{ id: corpus.id }, { id: silent.id }, { id: guided.id }],
          prompt: "Show the card first.",
        },
        visibility: "private",
      });
      const next = await beginChatMessage(opened.database, { siteId, ticket: ticket.ticket, content: "again" });
      const legacy: { input?: { instructions?: string } } = {};
      for await (const event of streamChatReply(opened.database, fakeStream(guided.id, legacy), {
        siteId,
        conversationId: next.conversationId,
        turnId: next.turnId,
        seq: next.seq,
        locale: next.locale,
        config,
      })) {
        void event;
      }
      assert.equal(legacy.input?.instructions, seen.input?.instructions);
      assert.equal(legacy.input?.instructions?.includes("Show the card first."), false);
    } finally {
      await opened.close();
    }
  });

  it("preserves chat email and window option patches when saved concurrently", async () => {
    const opened = await openDatabase();
    try {
      const config = cmsConfigFrom(opened.database);
      const ai = createAIService({
        app: {},
        registry: appAI,
        getConfig: async () => config,
        providers: { create: () => { throw new Error("unused"); } },
      });
      const formEmail = { enabled: true, recipient: "ops@example.com" };
      const options = [{ id: "contact", title: "Contact", reply: [{ id: crypto.randomUUID() }] }];
      const writes: number[] = [];
      const bothRead = Promise.withResolvers<void>();
      let reads = 0;
      const tracked = {
        async get(key: string) {
          const current = await config.get(key);
          reads += 1;
          if (reads === 2) bothRead.resolve();
          await bothRead.promise;
          return current;
        },
        set(key: string, input: Parameters<Config["set"]>[1], actor?: string, version?: number) {
          if (version !== undefined) writes.push(version);
          return config.set(key, input, actor, version);
        },
      };
      await Promise.all([
        writeAdminChatSettings(tracked, undefined, { formEmail }, ai),
        writeAdminChatSettings(tracked, undefined, { options }, ai),
      ]);
      const saved = await readChatSite(config);
      assert.deepEqual(saved.formEmail, formEmail);
      assert.deepEqual(saved.options, options);
      assert.deepEqual(writes, [0, 0, 1]);
    } finally {
      await opened.close();
    }
  });

  it("emails saved chat forms to the configured recipient once and keeps them when email fails", async () => {
    const opened = await openDatabase();
    const { database } = opened;
    try {
      const siteId = await insertSite(database);
      const config = memoryConfig();
      const form = await saveChatMessage(database, {
        siteId, keywords: "inquiry", type: "form",
        content: { text: "Contact", fields: [{ label: "Company", type: "text", options: [] }] },
      });
      const deliveries: { purpose: string; to: unknown; subject: string; text?: string; html?: string }[] = [];
      const notification = {
        config: async () => config,
        email: async () => ({
          async send(input: { purpose: string; to: unknown; subject: string; text?: string; html?: string }) {
            deliveries.push(input);
            assert.equal((await listChatSubmissions(database, siteId, { offset: 0, limit: 20 })).total, deliveries.length + 1);
            if (deliveries.length === 2) throw new Error("Mail unavailable");
            return { id: crypto.randomUUID() };
          },
        }),
      };
      const open = () => openChatTicket(database, config, { siteId });
      const submit = (ticket: string, company = "Example company") => submitChatCard(database, {
        siteId, ticket, id: form.id, values: { Company: company },
      }, notification);
      const invalidRecipient = { enabled: true, recipient: "ops@-example.com" };
      const option = { id: "contact", title: "Contact", reply: [{ id: form.id }] };
      await config.set("chat.site", { value: { options: [option], formEmail: invalidRecipient }, visibility: "private" });
      const recovered = await readChatSite(config, siteId);
      assert.deepEqual(recovered.options, [option]);
      assert.deepEqual(recovered.formEmail, { enabled: false, recipient: "" });
      await assert.rejects(writeChatSite(config, siteId, { formEmail: invalidRecipient }), ChatError);
      await config.set("chat.site", { value: { options: [] }, visibility: "private" });
      assert.deepEqual((await readChatSite(config, siteId)).formEmail, { enabled: false, recipient: "" });
      await submit((await open()).ticket);
      assert.equal(deliveries.length, 0);
      await assert.rejects(writeChatSite(config, siteId, { formEmail: { enabled: true, recipient: "" } }), ChatError);
      await writeChatSite(config, siteId, { formEmail: { enabled: true, recipient: " ops@example.com " } });
      const ticket = (await open()).ticket;
      assert.equal((await submit(ticket)).message.text, "Received.");
      await assert.rejects(submit(ticket), (error: unknown) => error instanceof ChatError && error.status === 409);
      assert.equal(deliveries.length, 1);
      assert.equal(deliveries[0]?.purpose, "chat.form.admin");
      assert.deepEqual(deliveries[0]?.to, { email: "ops@example.com" });
      assert.equal(deliveries[0]?.subject, "New chat form submission");
      assert.match(deliveries[0]?.text ?? "", /Company: Example company/);
      await assert.rejects(writeChatSite(config, siteId, {
        formEmail: { enabled: true, recipient: "ops@example.com", template: { subject: "Inquiry", text: "No answers" } },
      }), ChatError);
      const template = {
        subject: "Inquiry {{reference}}: {{fields.1}}",
        text: "Details:\n{{fields}}",
        html: "<p>{{fields.1}} / {{fields.2}}</p><p>{{fields}}</p>",
      };
      await writeChatSite(config, siteId, { formEmail: { enabled: true, recipient: "ops@example.com", template } });
      assert.deepEqual((await readChatSite(config, siteId)).formEmail.template, template);
      assert.equal((await submit((await open()).ticket, "<Example>\n{{reference}}")).message.text, "Received.");
      assert.equal(deliveries.length, 2);
      const submissions = await listChatSubmissions(database, siteId, { offset: 0, limit: 20 });
      const latest = submissions.items.find(item => JSON.stringify(item.payload).includes("<Example>"));
      assert.ok(latest);
      assert.equal(deliveries[1]?.subject, `Inquiry ${latest.id}: <Example> {{reference}}`);
      assert.equal(deliveries[1]?.text, "Details:\nCompany: <Example>\n{{reference}}");
      assert.equal(deliveries[1]?.html, "<p>&lt;Example&gt;<br>{{reference}} / </p><p>Company: &lt;Example&gt;<br>{{reference}}</p>");
      assert.equal(submissions.total, 3);
      const legacyTemplate = { subject: "Legacy inquiry", text: "Review <this>:\n{{fields}}" };
      await writeChatSite(config, siteId, {
        formEmail: { enabled: true, recipient: "legacy@example.com", template: legacyTemplate },
      });
      assert.deepEqual((await readChatSite(config, siteId)).formEmail.template, legacyTemplate);
      assert.equal((await submit((await open()).ticket, "<Legacy>")).message.text, "Received.");
      assert.equal(deliveries[2]?.text, "Review <this>:\nCompany: <Legacy>");
      assert.equal(deliveries[2]?.html, "<p>Review &lt;this&gt;:<br>Company: &lt;Legacy&gt;</p>");
      const interrupted = (await open()).ticket;
      await database.prepare(`
        create trigger reject_chat_form_ack before insert on chat_messages
        when new.role = 'assistant' and new.content = 'Received.'
        begin select raise(abort, 'form acknowledgement interrupted'); end
      `).run();
      await assert.rejects(submit(interrupted, "Saved before acknowledgement"), /form acknowledgement interrupted/);
      assert.equal(deliveries[3]?.text, "Review <this>:\nCompany: Saved before acknowledgement");
      await assert.rejects(submit(interrupted), (error: unknown) => error instanceof ChatError && error.status === 409);
      assert.equal(deliveries.length, 4);
    } finally {
      await opened.close();
    }
  });

  it("records form and choice submissions by message id", async () => {
    const opened = await openDatabase();
    try {
      const siteId = await insertSite(opened.database);
      const config = memoryConfig();
      const form = await saveChatMessage(opened.database, {
        siteId,
        keywords: "contact",
        type: "form",
        content: {
          text: "Contact",
          fields: [{ label: "Topic", type: "select", options: [{ label: "Sales" }] }],
        },
      });
      const choice = await saveChatMessage(opened.database, {
        siteId,
        keywords: "topic",
        type: "choice",
        content: {
          text: "Topic",
          prompt: "Ask which team should reply.",
          options: [{ label: "Sales" }, { label: "Support" }],
        },
      });
      const guided = await queryKnowledge(opened.database, siteId, ["topic"]);
      assert.equal(guided.messages.find((message) => message.id === choice.id)?.prompt, "Ask which team should reply.");
      const ticket = await openChatTicket(opened.database, config, { siteId, locale: "en" });
      await assert.rejects(
        () => submitChatCard(opened.database, { siteId, ticket: ticket.ticket, id: form.id, values: { Topic: "nope" } }),
        (error: unknown) => error instanceof ChatError,
      );
      const submitted = await submitChatCard(opened.database, {
        siteId,
        ticket: ticket.ticket,
        id: form.id,
        path: "/fr/contact",
        locale: "fr",
        values: { Topic: "Sales" },
      });
      assert.equal(submitted.message.text, "Received.");
      await assert.rejects(
        () => submitChatCard(opened.database, { siteId, ticket: ticket.ticket, id: form.id, values: { Topic: "Sales" } }),
        (error: unknown) => error instanceof ChatError && error.status === 409,
      );
      await chooseChatCard(opened.database, { siteId, ticket: ticket.ticket, id: choice.id, value: "Sales", path: "/de/products", locale: "de" });
      await assert.rejects(
        () => chooseChatCard(opened.database, { siteId, ticket: ticket.ticket, id: choice.id, value: "Support" }),
        (error: unknown) => error instanceof ChatError && error.status === 409,
      );
      const rows = await listChatSubmissions(opened.database, siteId, { offset: 0, limit: 20, messageId: choice.id, keyword: "sales" });
      assert.equal(rows.total, 1);
      assert.equal(rows.items[0]?.pagePath, "/de/products");
      assert.equal(rows.items[0]?.locale, "de");
      const stale = await listChatSubmissions(opened.database, siteId, { offset: 0, limit: 20, messageId: choice.id, keyword: "support" });
      assert.equal(stale.total, 0);
      const many = await saveChatMessage(opened.database, {
        siteId,
        keywords: "teams",
        type: "choice",
        content: { text: "Teams", selection: "multiple", submit: "Send", options: [{ label: "Sales" }, { label: "Support" }] },
      });
      const both = await chooseChatCard(opened.database, { siteId, ticket: ticket.ticket, id: many.id, values: ["Sales", "Support"] });
      assert.deepEqual(both.labels, ["Sales", "Support"]);
      await assert.rejects(
        () => chooseChatCard(opened.database, { siteId, ticket: ticket.ticket, id: many.id, values: ["Support"] }),
        (error: unknown) => error instanceof ChatError && error.status === 409,
      );
      const manyRows = await listChatSubmissions(opened.database, siteId, { offset: 0, limit: 20, messageId: many.id });
      assert.equal(manyRows.total, 1);
      assert.equal(manyRows.items[0]?.pagePath, null);
      assert.equal(manyRows.items[0]?.locale, null);
      assert.deepEqual(manyRows.items[0]?.payload, { kind: "choice", labels: ["Sales", "Support"] });
      assert.equal((await listChatSubmissions(opened.database, siteId, { offset: 0, limit: 20, messageId: many.id, keyword: "sales" })).total, 1);
      assert.equal((await listChatSubmissions(opened.database, siteId, { offset: 0, limit: 20, messageId: many.id, keyword: "support" })).total, 1);
      await assert.rejects(
        () => chooseChatCard(opened.database, { siteId, ticket: ticket.ticket, id: many.id, values: [] }),
        (error: unknown) => error instanceof ChatError && error.status === 409,
      );
      assert.equal((await listChatSubmissions(opened.database, siteId, { offset: 0, limit: 20, messageId: many.id })).total, 1);
      assert.equal(rows.items[0]?.kind, "choice");
      assert.equal(rows.items[0]?.messageId, choice.id);
      const forms = await listChatSubmissions(opened.database, siteId, { offset: 0, limit: 20, kind: "form", keyword: "Sales" });
      assert.equal(forms.total, 1);
      assert.equal(forms.items[0]?.pagePath, "/fr/contact");
      assert.equal(forms.items[0]?.locale, "fr");
      const keys = await listChatSubmissions(opened.database, siteId, { offset: 0, limit: 20, keyword: "kind" });
      assert.equal(keys.total, 0);
      const closed = await saveChatMessage(opened.database, {
        siteId,
        keywords: "later",
        type: "choice",
        content: { text: "Later", options: [{ label: "Yes" }] },
      });
      const last = await opened.database.prepare(
        "select conversation_id, seq from chat_messages order by seq desc limit 1",
      ).first<{ conversation_id: string; seq: number }>();
      const now = new Date().toISOString();
      const turnId = crypto.randomUUID();
      const recordId = crypto.randomUUID();
      await opened.database.prepare(
        "insert into chat_messages (id, conversation_id, turn_id, seq, role, kind, content, card_json, created_at) values (?, ?, ?, ?, 'assistant', 'card', ?, ?, ?)",
      ).bind(
        recordId,
        last?.conversation_id ?? "",
        turnId,
        (last?.seq ?? 0) + 1,
        closed.id,
        JSON.stringify({ id: closed.id, type: "choice", text: "Later", options: [{ label: "Yes" }, { label: "No" }] }),
        now,
      ).run();
      const picked = await chooseChatCard(opened.database, { siteId, ticket: ticket.ticket, id: closed.id, recordId, value: "Yes" });
      assert.equal(picked.value, "Yes");
      await assert.rejects(
        () => chooseChatCard(opened.database, { siteId, ticket: ticket.ticket, id: closed.id, recordId, value: "No" }),
        (error: unknown) => error instanceof ChatError && error.status === 409,
      );
      await opened.database.prepare(
        "insert into chat_messages (id, conversation_id, turn_id, seq, role, kind, content, card_json, created_at) values (?, ?, ?, ?, 'user', 'text', ?, '', ?)",
      ).bind(crypto.randomUUID(), last?.conversation_id ?? "", crypto.randomUUID(), (last?.seq ?? 0) + 2, "next", now).run();
      await assert.rejects(
        () => chooseChatCard(opened.database, { siteId, ticket: ticket.ticket, id: closed.id, value: "Yes" }),
        (error: unknown) => error instanceof ChatError && error.status === 409,
      );
      assert.equal(normalizeCardContent("choice", {
        text: "Pick one",
        options: [{ label: "A" }, { label: "A" }],
      }), undefined);
      assert.equal(normalizeCardContent("choice", {
        text: "Pick",
        selection: "multiple",
        submit: "Send",
        options: [{ label: "A" }],
      })?.submit, "Send");
      assert.equal(normalizeCardContent("choice", {
        text: "Pick",
        selection: "multiple",
        options: [{ label: "A" }],
      })?.selection, "multiple");
      assert.equal(normalizeCardContent("choice", {
        text: "Pick",
        selection: "single",
        options: [{ label: "A" }],
      })?.selection, undefined);
      assert.equal(normalizeCardContent("choice", {
        text: "Pick",
        selection: "both",
        options: [{ label: "A" }],
      }), undefined);
      const spokenMode = applySpokenCard(
        { id: "11111111-1111-4111-8111-111111111111", type: "choice", text: "Pick", selection: "multiple", options: [{ label: "A" }, { label: "B" }] },
        { selection: "single", text: "Choose", submit: "\u53d1\u9001", options: [{ label: "\u7532" }, { label: "\u4e59" }] },
      );
      assert.equal(spokenMode.type === "choice" ? spokenMode.selection : undefined, "multiple");
      assert.equal(spokenMode.type === "choice" ? spokenMode.submit : undefined, "\u53d1\u9001");
      assert.deepEqual(spokenMode.type === "choice" ? spokenMode.options : [], [{ label: "\u7532" }, { label: "\u4e59" }]);
      assert.equal(normalizeCardContent("form", {
        text: "Contact",
        fields: [
          { label: "Topic", type: "text" },
          { label: "Topic", type: "text" },
        ],
      }), undefined);
      await opened.database.batch(removeChatSiteStatements(opened.database, siteId));
      assert.equal((await listChatSubmissions(opened.database, siteId, { offset: 0, limit: 20 })).items.length, 0);
    } finally {
      await opened.close();
    }
  });

  it("accepts the wording the visitor was shown", async () => {
    const opened = await openDatabase();
    try {
      const siteId = await insertSite(opened.database);
      const config = memoryConfig();
      const choice = await saveChatMessage(opened.database, {
        siteId,
        keywords: "topic",
        type: "choice",
        content: { text: "Topic", options: [{ label: "Sales" }, { label: "Support" }] },
      });
      await writeChatSite(config, siteId, { greetings: [{ id: choice.id }], options: [] });
      const ticket = await openChatTicket(opened.database, config, { siteId, locale: "zh" });
      const greeting = await opened.database.prepare(
        "select id, conversation_id, seq, card_json from chat_messages where kind = 'card' and content = ?",
      ).bind(choice.id).first<{ id: string; conversation_id: string; seq: number; card_json: string }>();
      const spoken = JSON.parse(greeting?.card_json ?? "{}") as { text?: string; options?: { label: string }[] };
      spoken.text = "\u4e3b\u9898";
      spoken.options = [{ label: "\u9500\u552e" }, { label: "\u552e\u540e" }];
      await opened.database.prepare(
        "insert into chat_messages (id, conversation_id, turn_id, seq, role, kind, content, card_json, created_at) values (?, ?, ?, ?, 'assistant', 'card', ?, ?, ?)",
      ).bind(crypto.randomUUID(), greeting?.conversation_id ?? "", crypto.randomUUID(), (greeting?.seq ?? 0) + 1, choice.id, JSON.stringify(spoken), new Date().toISOString()).run();
      const chosen = await chooseChatCard(opened.database, { siteId, ticket: ticket.ticket, id: choice.id, value: "\u9500\u552e" });
      assert.equal(chosen.value, "\u9500\u552e");
      const stored = await opened.database.prepare(
        "select seq, card_json from chat_messages where kind = 'card' and content = ? order by seq asc",
      ).bind(choice.id).all<{ seq: number; card_json: string }>();
      assert.equal(stored.results[0]?.card_json.includes("\"selected\""), false);
      assert.equal(stored.results[1]?.card_json.includes("\"selected\":\"\u9500\u552e\""), true);
      const conversation = await readChatConversation(opened.database, siteId, greeting?.conversation_id ?? "");
      const cards = conversation.messages.filter((message) => message.kind === "card" && message.card?.type === "choice");
      assert.equal(cards[0]?.card?.type === "choice" ? cards[0].card.selected : "", undefined);
      assert.equal(cards[0]?.card?.type === "choice" ? cards[0].card.closed : false, undefined);
      assert.equal(cards[1]?.card?.type === "choice" ? cards[1].card.selected : "", "\u9500\u552e");
      const again = JSON.parse(greeting?.card_json ?? "{}") as { text?: string; options?: { label: string }[] };
      await opened.database.prepare(
        "insert into chat_messages (id, conversation_id, turn_id, seq, role, kind, content, card_json, created_at) values (?, ?, ?, ?, 'assistant', 'card', ?, ?, ?)",
      ).bind(crypto.randomUUID(), greeting?.conversation_id ?? "", crypto.randomUUID(), (greeting?.seq ?? 0) + 2, choice.id, JSON.stringify(again), new Date().toISOString()).run();
      const next = await chooseChatCard(opened.database, { siteId, ticket: ticket.ticket, id: choice.id, value: "Support" });
      assert.equal(next.value, "Support");
      const both = await listChatSubmissions(opened.database, siteId, { offset: 0, limit: 20, messageId: choice.id });
      assert.equal(both.total, 2);
    } finally {
      await opened.close();
    }
  });

  it("keeps new rows pending until spam is marked for deletion", async () => {
    const opened = await openDatabase();
    try {
      const siteId = await insertSite(opened.database);
      const config = memoryConfig();
      const form = await saveChatMessage(opened.database, {
        siteId,
        keywords: "contact",
        type: "form",
        content: { text: "Contact", fields: [{ label: "Note", type: "text", options: [] }] },
      });
      const ticket = await openChatTicket(opened.database, config, { siteId, locale: "en" });
      const conversations = await listChatConversations(opened.database, siteId, { offset: 0, limit: 20 });
      assert.equal(conversations.total, 1);
      assert.equal(conversations.items[0]?.mark, "pending");
      assert.deepEqual(conversations.marks, { pending: 1, useful: 0, spam: 0 });
      await submitChatCard(opened.database, { siteId, ticket: ticket.ticket, id: form.id, values: { Note: "bot" } });
      const submissions = await listChatSubmissions(opened.database, siteId, { offset: 0, limit: 20 });
      assert.equal(submissions.total, 1);
      assert.equal(submissions.items[0]?.mark, "pending");
      const conversationId = conversations.items[0]!.id;
      const submissionId = submissions.items[0]!.id;
      await markChatConversation(opened.database, siteId, conversationId, "spam");
      await markChatSubmission(opened.database, siteId, submissionId, "spam");
      assert.equal((await listChatConversations(opened.database, siteId, { offset: 0, limit: 20, mark: "spam" })).total, 1);
      assert.equal((await listChatConversations(opened.database, siteId, { offset: 0, limit: 20, mark: "pending" })).total, 0);
      assert.equal((await listChatSubmissions(opened.database, siteId, { offset: 0, limit: 20, mark: "spam" })).total, 1);
      assert.equal((await listChatSubmissions(opened.database, siteId, { offset: 0, limit: 20, mark: "useful" })).total, 0);
      assert.equal((await readChatConversation(opened.database, siteId, conversationId)).mark, "spam");
      await markChatConversation(opened.database, siteId, conversationId, "useful");
      const reviewed = await listChatConversations(opened.database, siteId, { offset: 0, limit: 20, mark: "useful" });
      assert.equal(reviewed.items[0]?.id, conversationId);
      assert.deepEqual(reviewed.marks, { pending: 0, useful: 1, spam: 0 });
      assert.deepEqual((await listChatSubmissions(opened.database, siteId, { offset: 0, limit: 20, mark: "pending" })).marks, { pending: 0, useful: 0, spam: 1 });
      await assert.rejects(
        () => markChatSubmission(opened.database, siteId, crypto.randomUUID(), "pending"),
        (error: unknown) => error instanceof ChatError && error.status === 404,
      );
    } finally {
      await opened.close();
    }
  });

  it("drops chat rows when the site is discarded", async () => {
    const opened = await openDatabase();
    try {
      const siteId = await insertSite(opened.database);
      const config = memoryConfig();
      const choice = await saveChatMessage(opened.database, {
        siteId,
        keywords: "topic",
        type: "choice",
        content: { text: "Topic", options: [{ label: "Sales" }] },
      });
      await writeChatSite(config, siteId, { greetings: [{ id: choice.id }], options: [] });
      const now = "2026-01-01T00:00:00.000Z";
      await opened.database.prepare(
        "insert into config_records (id, key, value_raw, encoding, visibility, version, created_at, created_by, updated_at, updated_by) values (?, 'chat.site', ?, 'json-row', 'private', 1, ?, 'test', ?, 'test')",
      ).bind(crypto.randomUUID(), JSON.stringify({ greetings: [{ id: choice.id }], options: [], appearance: { name: "", launcherAssetId: "", closeAssetId: "", avatarAssetId: "" } }), now, now).run();
      const ticket = await openChatTicket(opened.database, config, { siteId, locale: "en" });
      await chooseChatCard(opened.database, { siteId, ticket: ticket.ticket, id: choice.id, value: "Sales" });
      const before = await opened.database.prepare("select count(*) as count from chat_submissions").first<{ count: number }>();
      assert.equal(before?.count, 1);
      await previewChat({ database: opened.database, config, siteId, scope: "a".repeat(64) }).open({ store: true });
      await discardChatSite(opened.database);

      const library = await opened.database.prepare("select count(*) as count from chat_library").first<{ count: number }>();
      const conversations = await opened.database.prepare("select count(*) as count from chat_conversations").first<{ count: number }>();
      const submissions = await opened.database.prepare("select count(*) as count from chat_submissions").first<{ count: number }>();
      const settings = await opened.database.prepare("select key from config_records where key = 'chat.site'").first();
      assert.equal(library?.count, 0);
      assert.equal(conversations?.count, 0);
      assert.equal(submissions?.count, 0);
      assert.deepEqual(await opened.database.prepare("select count(*) as count from chat_preview_sessions").first(), { count: 0 });
      assert.equal(settings, null);
    } finally {
      await opened.close();
    }
  });

  it("stores the largest form the editor allows", async () => {
    const opened = await openDatabase();
    try {
      const siteId = await insertSite(opened.database);
      const fields = Array.from({ length: 12 }, (_, index) => ({
        label: `${index}`.padEnd(80, "l"),
        type: "text" as const,
      }));
      const wide = await saveChatMessage(opened.database, {
        siteId,
        keywords: "form",
        type: "form",
        content: {
          text: "t".repeat(2_000),
          fields: Array.from({ length: 12 }, (_, index) => ({
            label: `${index}`.padEnd(80, "l"),
            type: "select",
            options: Array.from({ length: 12 }, (_, optionIndex) => ({
              label: `${optionIndex}`.padEnd(40, "l"),
            })),
          })),
        },
      });
      assert.equal(typeof wide.id, "string");
      assert.equal(normalizeCardContent("social", {
        kind: "webchat",
        assetId: "22222222-2222-4222-8222-222222222222",
        title: "Desk",
        description: "Desk hours",
        reach: { type: "webchat", text: "m".repeat(501) },
      }), undefined);
      assert.equal(normalizeCardContent("social", {
        kind: "webchat",
        assetId: "22222222-2222-4222-8222-222222222222",
        title: "Desk",
        description: "",
        reach: { type: "webchat", text: "Call the desk" },
      }), undefined);
      const saved = await saveChatMessage(opened.database, {
        siteId,
        keywords: "form",
        type: "form",
        content: { text: "Long", fields },
      });
      const ticket = await openChatTicket(opened.database, memoryConfig(), { siteId, locale: "en" });
      const values = Object.fromEntries(fields.map((field) => [field.label, "v".repeat(1_200)]));
      const submitted = await submitChatCard(opened.database, {
        siteId,
        ticket: ticket.ticket,
        id: saved.id,
        values,
      });
      assert.equal(submitted.message.text, "Received.");
      const rows = await listChatSubmissions(opened.database, siteId, { offset: 0, limit: 10, messageId: saved.id, kind: "form" });
      assert.ok(rows.items[0]?.payload.kind === "form");
      assert.equal(rows.items[0]?.payload.fields?.length, 12);
      assert.equal(rows.items[0]?.payload.fields?.[0]?.value.length, 1_200);
    } finally {
      await opened.close();
    }
  });

  it("replays the visitor answer and the public card after the library row is gone", async () => {
    const opened = await openDatabase();
    try {
      const siteId = await insertSite(opened.database);
      const config = memoryConfig();
      const assetId = "33333333-3333-4333-8333-333333333333";
      const linkId = "55555555-5555-4555-8555-555555555555";
      const fileLinkId = "77777777-7777-4777-8777-777777777777";
      await insertChatImage(opened.database, assetId, "image/hours.webp");
      await insertChatLink(opened.database, linkId, "https://example.com/hours");
      await insertChatLink(opened.database, fileLinkId, "/hours.pdf");
      const choice = await saveChatMessage(opened.database, {
        siteId,
        keywords: "topic",
        type: "choice",
        content: {
          text: "Topic",
          prompt: "Ask which team should reply.",
          options: [{ label: "Sales" }, { label: "Support" }],
        },
      });
      const form = await saveChatMessage(opened.database, {
        siteId,
        keywords: "contact",
        type: "form",
        content: {
          text: "Contact",
          fields: [{ label: "Topic", type: "select", options: [{ label: "Sales" }] }],
        },
      });
      const link = await saveChatMessage(opened.database, {
        siteId,
        keywords: "hours",
        type: "link",
        content: {
          assetId,
          description: "Opening hours",
          link: { reference: "asset.link", id: linkId, target: "_blank" },
        },
      });
      const file = await saveChatMessage(opened.database, {
        siteId,
        keywords: "file",
        type: "image",
        content: {
          image: assetId,
          link: { reference: "asset.link", id: fileLinkId, target: "_blank" },
        },
      });
      await writeChatSite(config, siteId, {
        greetings: [{ id: link.id }, { id: file.id }, { id: choice.id }, { id: form.id }],
        options: [],
      });
      const ticket = await openChatTicket(opened.database, config, { siteId, locale: "en" });
      await deleteChatMessage(opened.database, siteId, link.id);
      await deleteChatMessage(opened.database, siteId, file.id);
      const chosen = await chooseChatCard(opened.database, { siteId, ticket: ticket.ticket, id: choice.id, value: "Sales" });
      assert.equal(chosen.value, "Sales");
      await submitChatCard(opened.database, { siteId, ticket: ticket.ticket, id: form.id, values: { Topic: "Sales" } });
      const started = await beginChatMessage(opened.database, { siteId, ticket: ticket.ticket, content: "thanks" });
      const seen: { input?: { messages?: readonly { role: string; content: string }[] } } = {};
      for await (const event of streamChatReply(opened.database, fakeStream(choice.id, seen), {
        siteId,
        conversationId: started.conversationId,
        turnId: started.turnId,
        seq: started.seq,
        locale: started.locale,
        config,
      })) {
        void event;
      }
      const history = seen.input?.messages ?? [];
      const text = history.map((message) => message.content).join("\n");
      assert.equal(text.includes("Ask which team should reply."), true);
      assert.equal(history.some((message) => message.role === "user" && message.content.includes("Sales")), true);
      assert.equal(history.some((message) => message.role === "user" && message.content.includes("Topic: Sales")), true);
      assert.equal(text.includes("\"target\":\"_blank\""), true);
      assert.equal(text.includes("https://example.com/hours"), true);
      assert.equal(text.includes("\"url\":\"/hours.pdf\""), true);
      assert.equal(text.includes("\"reference\""), false);
      const conversation = await readChatConversation(opened.database, siteId, started.conversationId);
      const formCard = conversation.messages.find((message) => message.card?.type === "form")?.card;
      assert.equal(formCard?.answers?.[0]?.label, "Topic");
      assert.equal(formCard?.answers?.[0]?.value, "Sales");
      const formBackup = await opened.database.prepare(
        "select card_json from chat_messages where conversation_id = ? and kind = 'card' and content = ?",
      ).bind(started.conversationId, form.id).first<{ card_json: string }>();
      const choiceBackups = await opened.database.prepare(
        "select card_json from chat_messages where conversation_id = ? and kind = 'card' and content = ?",
      ).bind(started.conversationId, choice.id).all<{ card_json: string }>();
      assert.equal(formBackup?.card_json.includes("\"value\":\"Sales\""), true);
      assert.equal(choiceBackups.results.some((row) => row.card_json.includes("\"selected\":\"Sales\"")), true);
    } finally {
      await opened.close();
    }
  });

  it("uses a same-site delivery link for public downloads on HTTP storage", async () => {
    const opened = await openDatabase();
    try {
      const { database } = opened;
      const fileId = crypto.randomUUID();
      await insertChatImage(database, fileId, "catalog/guide.pdf");
      await database.prepare("update cms_asset_resource_extensions set asset_type='file', content_type='application/pdf' where id=?").bind(fileId).run();
      await database.prepare("update storage_entries set asset_type='file' where delivery_path='catalog/guide.pdf'").run();
      const local = await readPublicDownloadFiles(database, [fileId], "http://localhost:3002/default");
      assert.equal(local.get(fileId)?.url, "/_/public/storage/content?deliveryPath=catalog%2Fguide.pdf");
      const hosted = await readPublicDownloadFiles(database, [fileId], "https://assets.example");
      assert.equal(hosted.get(fileId)?.url, "https://assets.example/catalog/guide.pdf");
    } finally {
      await opened.close();
    }
  });

  it("finds focused source passages when an English search term uses a related word form", async () => {
    const opened = await openDatabase();
    const { database } = opened;
    try {
      await createCmsSiteService(database).create({
        defaultLocale: "en-us", supportedLocales: ["en-us", "zh"], defaultCurrency: "usd",
        domains: [{ host: "chat.example", canonicalPolicy: "independent" }],
      });
      const properties = [{ key: "title", type: "text", summary: "title" }, { key: "detail", type: "rich" }, { key: "description", type: "textarea" }];
      for (const [key, title, text] of [
        ["guide", "Labels for circular packaging", "Wash-off labels support container reuse. " + "General introduction. ".repeat(35) +
          "Main Applications. Wash-off labels are suitable for beer bottles, glass bottles, plastic bottles, plastic containers, plastic buckets, reusable packaging systems, and returnable bottle programs."],
        ["other", "Removable labels", "Removable labels are used for temporary promotions."],
      ]) {
        const entryId = crypto.randomUUID();
        await insertContentPage(database, { moduleId: crypto.randomUUID(), pageId: crypto.randomUUID(), entryId, key, path: "/" + key }, properties);
        const block = (type: string, text: string) => ({ type, content: [{ type: "text", text }] });
        const content = key === "guide" ? [
          block("paragraph", "General introduction. ".repeat(35)),
          block("heading", "Main Applications"),
          block("paragraph", "Wash-off labels are suitable for:"),
          ...["Beer bottles", "Glass bottles", "Plastic bottles", "Plastic containers", "Plastic buckets", "Reusable packaging systems", "Returnable bottle programs"].map(item => block("bulletListItem", item)),
          block("heading", "Removable labels"),
          block("paragraph", "Removable labels are suitable for:"),
          block("bulletListItem", "Logistics containers"),
          block("bulletListItem", "Retail labeling"),
        ] : [block("paragraph", text)];
        const document = { content, references: [] };
        await database.prepare(`update "cms_entry_${key}" set field_title=?, field_detail=?, field_description=? where id=?`)
          .bind(title, JSON.stringify(document), "Unscoped summary about labels and retail.", entryId).run();
        await database.prepare("insert into cms_index_search (owner_id,locale,field_key,position,search_text) values (?,'en-us','detail',0,?)")
          .bind(entryId, text.toLowerCase()).run();
        if (key === "other") {
          await database.prepare("insert into cms_index_search (owner_id,locale,field_key,position,search_text) values (?,'en-us','title',0,?)")
            .bind(entryId, title.toLowerCase()).run();
        }
      }
      const tool = (await cmsAITools.load()).tools.find(item => item.key === "cms.entry.search.public")!;
      const search = await tool.create({ database: async () => database, config: async () => cmsConfigFrom(database) });
      const input = tool.input.parse({ terms: ["washable labels", "removable labels"], focus: ["used for", "suitable for", "applications"] });
      const output = await search(input, { agent: "chat.support", context: { locale: "zh" } }) as {
        items: { path: string; source: { title: string; href: string }; excerpts: { kind: string; text: string }[]; matchedFocusTerms: string[] }[];
      };
      assert.equal(output.items[0]?.path, "/guide");
      assert.deepEqual(output.items[0]?.source, { title: "Labels for circular packaging", href: "/guide" });
      assert.deepEqual(output.items[0]?.matchedFocusTerms, ["washable labels", "removable labels"]);
      assert.equal(output.items[0]?.excerpts[0]?.kind, "list");
      assert.doesNotMatch(output.items[0]?.excerpts[0]?.text ?? "", /Logistics containers|Retail labeling/);
      assert.match(output.items[0]?.excerpts[1]?.text ?? "", /Logistics containers/);
      assert.equal(output.items[0]?.excerpts.some(excerpt => excerpt.text.includes("Unscoped summary")), false);
      const singleTopicInput = tool.input.parse({ ...input, primaryTopicOnly: true });
      const singleTopic = await search(singleTopicInput, { agent: "chat.support", context: { locale: "zh" } }) as typeof output;
      assert.deepEqual(singleTopic.items.map(item => item.path), ["/guide"]);
      assert.deepEqual(singleTopic.items[0]?.matchedFocusTerms, ["washable labels"]);
      assert.deepEqual(singleTopic.items[0]?.excerpts, output.items[0]?.excerpts.slice(0, 1));
      const contextTool = (await chatAITools.load()).tools.find(item => item.key === "chat.context.get")!;
      const readPage = await contextTool.create({ database: async () => database, config: async () => cmsConfigFrom(database) });
      const pageInput = contextTool.input.parse({ keyword: "wash-off labels", focus: ["applications", "suitable for"] });
      const currentPage = await readPage(pageInput, { agent: "chat.support", context: { previewPath: "/guide", locale: "zh" } }) as
        { entry: (typeof output.items)[number] };
      assert.deepEqual(currentPage.entry.source, output.items[0]?.source);
      assert.deepEqual(currentPage.entry.excerpts, singleTopic.items[0]?.excerpts);
      const ranking = { terms: ["wash-off labels", "removable labels"] };
      const broad = await search(tool.input.parse(ranking), { agent: "chat.support" }) as typeof output;
      const primary = await search(tool.input.parse({ ...ranking, primaryTopicOnly: true }), { agent: "chat.support" }) as typeof output;
      assert.deepEqual(broad.items.map(item => item.path), ["/other", "/guide"]);
      assert.deepEqual(primary.items.map(item => item.path), ["/guide", "/other"]);
      const queryTool = (await cmsAITools.load()).tools.find(item => item.key === "cms.entry.query.public")!;
      const query = await queryTool.create({ database: async () => database, translation: async () => undefined });
      const guide = await database.prepare("select id from cms_modules where key='guide'").first<{ id: string }>();
      const detail = await query(queryTool.input.parse({ moduleId: guide!.id, requireActive: true }), { agent: "chat.support" }) as
        { items: { source: { title: string; href: string } }[] };
      assert.deepEqual(detail.items[0]?.source, output.items[0]?.source);
      assert.deepEqual(await query(queryTool.input.parse({ moduleKey: "guide", requireActive: true }), { agent: "chat.support" }), detail);
      const keywordQuery = queryTool.input.parse({ moduleKey: "guide", keyword: "wash-off labels", locale: "zh", requireActive: true });
      const localized = await query(keywordQuery, { agent: "test" }) as typeof detail;
      assert.deepEqual(localized.items, []);
      const sourceScoped = await query(keywordQuery, {
        agent: "chat.support", context: { contentSearchLocale: "source" },
      }) as typeof detail;
      assert.deepEqual(sourceScoped.items.map(item => item.source), [output.items[0]?.source]);
      assert.equal(queryTool.input.safeParse({ moduleId: guide!.id, moduleKey: "guide" }).success, false);
      assert.equal(queryTool.input.safeParse({}).success, false);
      await assert.rejects(async () => query(queryTool.input.parse({ moduleKey: "unknown" }), { agent: "chat.support" }), /CMS module not found/);
      const schemaTool = (await cmsAITools.load()).tools.find(item => item.key === "cms.entry.schema.public")!;
      const schema = await schemaTool.create({ database: async () => database });
      assert.deepEqual(await schema(schemaTool.input.parse({ moduleKey: "guide" }), { agent: "chat.support" }),
        await schema(schemaTool.input.parse({ moduleId: guide!.id }), { agent: "chat.support" }));
      const scoped = await search(tool.input.parse({ ...input, moduleKey: "other" }), { agent: "chat.support" }) as typeof output;
      assert.deepEqual(scoped.items.map(item => item.path), ["/other"]);
      assert.match(output.items[0]?.excerpts[0]?.text ?? "", /beer bottles.*plastic buckets.*returnable bottle programs/is);
    } finally {
      await opened.close();
    }
  });

  it("searches source-language public entries across modules and renders a verified download in the same turn", async () => {
    const opened = await openDatabase();
    const { database } = opened;
    try {
      const siteId = await insertSite(database);
      const config = cmsConfigFrom(database);
      const now = "2026-01-01T00:00:00.000Z";
      const fileId = crypto.randomUUID();
      const unavailableFileId = crypto.randomUUID();
      const sourceId = crypto.randomUUID();
      const fileUrl = "https://downloads.example/guide.pdf";
      await database.prepare(
        "insert into cms_asset_sources (id, key, label, provider_key, resource_driver_key, directory_driver_key, config_json, status, revision, created_at, updated_at) values (?, 'files', 'Files', 'remote-url', 'remote-file', 'asset-virtual', '{}', 'active', 1, ?, ?)",
      ).bind(sourceId, now, now).run();
      const inactiveFiles = [unavailableFileId, ...Array.from({ length: 4 }, () => crypto.randomUUID())];
      for (const id of [fileId, ...inactiveFiles]) {
        const status = id === fileId ? "active" : "inactive";
        await database.prepare(
          "insert into cms_asset_resource_extensions (id, source_id, resource_id, title, asset_type, content_type, status, revision, created_at, updated_at) values (?, ?, ?, 'Guide PDF', 'file', 'application/pdf', ?, 1, ?, ?)",
        ).bind(id, sourceId, fileUrl + (status === "inactive" ? "?old=" + id : ""), status, now, now).run();
      }
      const properties = [
        { key: "title", type: "text", summary: "title" },
        { key: "description", type: "textarea" },
        { key: "detail", type: "rich" },
        { key: "internal", type: "text", visibility: "private" },
        { key: "downloads", type: "files" },
      ];
      const ids = new Map<string, string>();
      for (const key of ["product", "guide", "inactive-page", "inactive-module", "inactive-entry", "private-model"]) {
        const moduleId = crypto.randomUUID();
        const entryId = crypto.randomUUID();
        const pageId = crypto.randomUUID();
        const title = key === "guide" ? "\u6237\u5916\u80f6\u5e26\u624b\u518c" : "\u6237\u5916\u80f6\u5e26";
        const description = key === "guide" ? "\u6237\u5916\u80f6\u5e26 " + "\u65bd\u5de5\u51c6\u5907 ".repeat(100) + "\u538b\u5408\u538b\u529b\u4e3a 0.2 MPa" : "\u9632\u6c34\u80f6\u5e26";
        const downloads = key === "guide" ? [...inactiveFiles, fileId].map(id => ({ reference: "asset.file", id })) : [];
        await insertContentPage(database, { moduleId, pageId, entryId, key, path: "/" + key }, properties);
        ids.set(key, entryId);
        await database.prepare(
          `update "cms_entry_${key}" set field_title=?, field_description=?, field_internal=?, field_downloads=? where id=?`,
        ).bind(title, description, "\u5185\u90e8\u5907\u6ce8", JSON.stringify(downloads), entryId).run();
        for (const [locale, field, value] of [
          ["zh", "title", title], ["zh", "description", description], ["zh", "internal", "\u5185\u90e8\u5907\u6ce8"],
          ["en", "title", "outdoor installation manual"],
        ]) {
          await database.prepare("insert into cms_index_search (owner_id, locale, field_key, position, search_text) values (?, ?, ?, 0, ?)")
            .bind(entryId, locale, field, value).run();
        }
        if (key === "inactive-page") await database.prepare("update cms_pages set status='inactive' where id=?").bind(pageId).run();
        if (key === "inactive-module") await database.prepare("update cms_modules set status='inactive' where id=?").bind(moduleId).run();
        if (key === "inactive-entry") await database.prepare(`update "cms_entry_${key}" set status='inactive' where id=?`).bind(entryId).run();
        if (key === "private-model") {
          await database.prepare("update cms_modules set type='model', visibility='private' where id=?").bind(moduleId).run();
        }
      }
      const section = {
        content: [
          { type: "heading", content: [{ type: "text", text: "\u7c98\u8d34\u6b65\u9aa4" }] },
          { type: "paragraph", content: [{ type: "text", text: "\u6e05\u7406\u8868\u9762 ".repeat(100) + "\u68c0\u67e5\u7c98\u63a5\u8fb9\u7f18" }] },
        ],
        references: [],
      };
      await database.prepare('update "cms_entry_guide" set field_detail=? where id=?')
        .bind(JSON.stringify(section), ids.get("guide")).run();
      const tool = (await cmsAITools.load()).tools.find(item => item.key === "cms.entry.search.public")!;
      const execute = await tool.create({ database: async () => database, config: async () => config });
      const search = async (args: unknown) => await execute(tool.input.parse(args), {
        agent: "chat.support", context: { siteId, locale: "en" },
      }) as { locale: string; items: { id: string; path: string; excerpts: { text: string }[]; files: { id: string; url: string }[] }[] };
      const found = await search({ terms: ["\u6237\u5916\u80f6\u5e26\u624b\u518c", "\u6237\u5916\u80f6\u5e26"], includeFiles: true });
      assert.equal(found.locale, "zh");
      assert.deepEqual(found.items.map(item => item.id), [ids.get("guide"), ids.get("product")]);
      assert.equal(found.items[0]?.path, "/guide");
      assert.deepEqual(found.items[0]?.files.map(file => file.url), [fileUrl]);
      assert.equal(JSON.stringify(found).includes("\u5185\u90e8\u5907\u6ce8"), false);
      assert.deepEqual((await search({ terms: ["\u5185\u90e8\u5907\u6ce8"] })).items, []);
      assert.deepEqual((await search({ terms: ["outdoor installation manual"] })).items, []);
      assert.deepEqual((await search({ terms: ["\u6237\u5916\u80f6\u5e26"], moduleKey: "Product" })).items.map(item => item.id), [ids.get("product")]);
      const focused = await search({ terms: ["\u538b\u5408\u538b\u529b", "\u6237\u5916\u80f6\u5e26"], moduleKey: "guide" });
      assert.match(focused.items[0]?.excerpts[0]?.text ?? "", /\u538b\u5408\u538b\u529b\u4e3a 0.2 MPa/);

      const productModule = await database.prepare("select id from cms_modules where key='product'").first<{ id: string }>();
      for (let index = 0; index < 6; index++) {
        const pageId = crypto.randomUUID();
        const entryId = crypto.randomUUID();
        const path = "/product-" + index;
        await database.batch([
          database.prepare("insert into cms_pages (id,module_id,route_prefix,route_key,route_path,template_key,content_json,status,created_at,updated_at) values (?,?,'',?,?,'page','{}','active',?,?)")
            .bind(pageId, productModule!.id, path, path, now, now),
          database.prepare("insert into cms_entry_product (id,module_id,page_id,status,created_at,updated_at,field_title,field_downloads) values (?,?,?,'active',?,?,'\u6237\u5916\u80f6\u5e26','[]')")
            .bind(entryId, productModule!.id, pageId, now, now),
          database.prepare("insert into cms_index_search (owner_id,locale,field_key,position,search_text) values (?,'zh','title',0,'\u6237\u5916\u80f6\u5e26')").bind(entryId),
        ]);
      }
      assert.equal((await search({ terms: ["\u6237\u5916\u80f6\u5e26"] })).items.some(item => item.id === ids.get("guide")), false);
      const downloadResults = await search({ terms: ["\u6237\u5916\u80f6\u5e26"], includeFiles: true });
      assert.equal(downloadResults.items[0]?.id, ids.get("guide"));
      assert.deepEqual(downloadResults.items[0]?.files.map(file => file.id), [fileId]);
      const ticket = await openChatTicket(database, config, { siteId, locale: "en", path: "/en/guide" });
      const started = await beginChatMessage(database, { siteId, ticket: ticket.ticket, content: "Can I download the outdoor widget manual?" });
      const contextTool = (await chatAITools.load()).tools.find(item => item.key === "chat.context.get")!;
      const readContext = await contextTool.create({ database: async () => database, config: async () => config });
      const place = await readContext({ keyword: "\u7c98\u8d34\u6b65\u9aa4", includeFiles: true }, {
        agent: "chat.support", context: { siteId, conversationId: started.conversationId },
      }) as { locale: string; entry: { id: string; excerpts: { text: string }[]; files: { id: string }[] } };
      assert.equal(place.locale, "en");
      assert.equal(place.entry.id, ids.get("guide"));
      assert.match(place.entry.excerpts[0]?.text ?? "", /\u68c0\u67e5\u7c98\u63a5\u8fb9\u7f18/);
      assert.doesNotMatch(place.entry.excerpts[0]?.text ?? "", /heading|paragraph/);
      assert.deepEqual(place.entry.files.map(file => file.id), [fileId]);
      const form = await saveChatMessage(database, {
        siteId, keywords: "inquiry", type: "form",
        content: { text: "Ask for technical confirmation", fields: [{ label: "Question", type: "text", options: [] }] },
      });
      const formLookup = await queryKnowledge(database, siteId, [], "form");
      const marker = (id: string) => `[[${JSON.stringify({ fileId: id, label: "Download guide" })}]]`;
      const events = [];
      for await (const event of streamChatReply(database, {
        async *stream(input) {
          assert.match(input.instructions ?? "", /source content locale is zh/);
          assert.equal(input.answerAfterTool, undefined);
          assert.equal(input.context?.contentSearchLocale, "source");
          yield { type: "tool-start", key: tool.key };
          yield { type: "tool-end", key: tool.key, output: downloadResults };
          yield { type: "tool-start", key: "chat.knowledge.query" };
          yield { type: "tool-end", key: "chat.knowledge.query", output: formLookup };
          yield { type: "text", text: marker(fileId) + marker(unavailableFileId)
            + `[[{"sourceId":"${ids.get("guide")}","label":"Guide source","href":"https://wrong.example/"}]][[{"sourceId":"unknown"}]][[{"id":"${form.id}"}]]` };
          yield { type: "done", text: "", finishReason: "stop" };
        },
      }, { siteId, ...started, config })) events.push(event);
      assert.deepEqual(events.filter(event => event.event === "status").map(event => event.name),
        [tool.key, tool.key, "chat.knowledge.query", "chat.knowledge.query"]);
      assert.equal(events.flatMap(event => event.event === "text" ? [event.text] : []).join(""), `[Download guide](${fileUrl})[Guide source](/guide)`);
      assert.equal(events.find(event => event.event === "card")?.card.type, "form");
      assert.equal(events.at(-1)?.event, "done");
    } finally {
      await opened.close();
    }
  });

  it("stores the current page on the conversation and reads it after the address changes", async () => {
    const opened = await openDatabase();
    try {
      const siteId = await insertSite(opened.database);
      const config = memoryConfig();
      const product = {
        moduleId: "11111111-1111-4111-8111-111111111111",
        pageId: "22222222-2222-4222-8222-222222222222",
        entryId: "33333333-3333-4333-8333-333333333333",
      };
      const about = {
        moduleId: "44444444-4444-4444-8444-444444444444",
        pageId: "55555555-5555-4555-8555-555555555555",
        entryId: "66666666-6666-4666-8666-666666666666",
      };
      await insertContentPage(opened.database, { ...product, key: "product", path: "/products/widget" });
      await insertContentPage(opened.database, { ...about, key: "about", path: "/about" });
      const ticket = await openChatTicket(opened.database, config, { siteId, locale: "en", path: "/en/products/widget" });
      const created = await opened.database.prepare(
        "select id, page_path, module_id, entry_id, page_id from chat_conversations",
      ).first<{ id: string; page_path: string; module_id: string | null; entry_id: string | null; page_id: string | null }>();
      assert.equal(created?.page_path, "/en/products/widget");
      assert.equal(created?.module_id, product.moduleId);
      assert.equal(created?.entry_id, product.entryId);
      assert.equal(created?.page_id, product.pageId);
      await opened.database.prepare("delete from cms_entry_product where id = ?").bind(product.entryId).run();
      await opened.database.prepare("delete from cms_pages where id = ?").bind(product.pageId).run();
      const same = await beginChatMessage(opened.database, { siteId, ticket: ticket.ticket, content: "still here", path: "/en/products/widget" });
      assert.equal(same.placeChanged, false);
      const kept = await readChatConversation(opened.database, siteId, same.conversationId);
      assert.equal(kept.moduleId, product.moduleId);
      assert.equal(kept.entryId, product.entryId);
      assert.equal(kept.pageId, product.pageId);
      const moved = await beginChatMessage(opened.database, { siteId, ticket: ticket.ticket, content: "now about", path: "/about", locale: "zh" });
      assert.equal(moved.placeChanged, true);
      const next = await readChatConversation(opened.database, siteId, moved.conversationId);
      assert.equal(next.path, "/about");
      assert.equal(next.locale, "zh");
      assert.equal(next.moduleId, about.moduleId);
      assert.equal(next.entryId, about.entryId);
      assert.equal(next.pageId, about.pageId);
      const place = await readChatContext(opened.database, moved.conversationId);
      assert.deepEqual(place, {
        path: "/about",
        locale: "zh",
        moduleId: about.moduleId,
        entryId: about.entryId,
        pageId: about.pageId,
      });
      const encoded = JSON.stringify(place);
      assert.equal(encoded.includes("theme"), false);
      assert.equal(encoded.includes("refs"), false);
      const seen: { input?: { messages?: readonly { role: string; content: string }[] } } = {};
      for await (const event of streamChatReply(opened.database, fakeStream(about.entryId, seen), {
        siteId,
        conversationId: moved.conversationId,
        turnId: moved.turnId,
        seq: moved.seq,
        locale: moved.locale,
        config,
        placeChanged: moved.placeChanged,
      })) {
        void event;
      }
      const lastUser = [...(seen.input?.messages ?? [])].reverse().find((message) => message.role === "user");
      assert.equal(lastUser?.content.includes(chatPlaceChangedNote), true);
      assert.equal(lastUser?.content.includes("theme"), false);
      const stored = await opened.database.prepare(
        "select content from chat_messages where conversation_id = ? and role = 'user'",
      ).bind(moved.conversationId).all<{ content: string }>();
      assert.equal(stored.results.some((row) => row.content.includes(chatPlaceChangedNote)), false);
      const missing = await beginChatMessage(opened.database, { siteId, ticket: ticket.ticket, content: "gone", path: "/missing" });
      const cleared = await readChatConversation(opened.database, siteId, missing.conversationId);
      assert.equal(cleared.moduleId, null);
      assert.equal(cleared.entryId, null);
      assert.equal(cleared.pageId, null);
      assert.equal(cleared.locale, "zh");
      assert.deepEqual(await readChatContext(opened.database, missing.conversationId), {
        path: "/missing",
        locale: "zh",
        moduleId: null,
        entryId: null,
        pageId: null,
      });
    } finally {
      await opened.close();
    }
  });
});

function memoryConfig(): Config {
  const values = new Map<string, JsonValue>();
  const present = (key: string, value: JsonValue): ConfigRecord => ({
    key,
    value,
    encoding: "json-row",
    visibility: "private",
    version: 1,
    updatedAt: "2026-01-01T00:00:00.000Z",
  });
  return {
    async overview() { throw new Error("unused"); },
    async list() {
      return { items: [], total: 0, page: 1, pageSize: 1, pageCount: 0 };
    },
    async get(key) {
      const value = values.get(key);
      return value === undefined ? undefined : present(key, value);
    },
    async getMany(keys) {
      return Promise.all(keys.map((key) => this.get(key)));
    },
    async getPublic(key) {
      return this.get(key);
    },
    async getManyPublic(keys) {
      return Promise.all(keys.map((key) => this.getPublic(key)));
    },
    async prepareSet() {
      throw new Error("unused");
    },
    async set(key, input) {
      values.set(key, input.value as JsonValue);
      return present(key, input.value as JsonValue);
    },
    async prepareDelete() {
      throw new Error("unused");
    },
    prepareLiveGuard() {
      throw new Error("unused");
    },
    async delete(key) {
      return values.delete(key);
    },
  };
}

async function insertModelEntryLink(database: Database, moduleId: string, entryId: string, linkId: string) {
  const now = "2026-01-01T00:00:00.000Z";
  await database.prepare(
    "insert into cms_modules (id, key, name, group_key, type, visibility, route_prefix, sort_order, status, revision, created_at, updated_at) values (?, 'hours', 'Hours', 'content', 'model', 'public', '', 0, 'active', 1, ?, ?)",
  ).bind(moduleId, now, now).run();
  await installEntityFixture(database, moduleId, { key: "hours", entryProperties: [{ key: "website", type: "link" }] });
  await database.prepare("insert into cms_entry_hours (id,module_id,status,created_at,updated_at,field_website) values (?,?,'active',?,?,?)")
    .bind(entryId,moduleId,now,now,JSON.stringify({ reference: "asset.link", id: linkId, target: "_blank" })).run();
}

async function insertContentPage(
  database: Database,
  page: Readonly<{ moduleId: string; pageId: string; entryId: string; key: string; path: string }>,
  entryProperties?: readonly ManifestField[],
) {
  const now = "2026-01-01T00:00:00.000Z";
  await database.prepare(
    "insert into cms_modules (id, key, name, group_key, type, visibility, route_prefix, sort_order, status, revision, created_at, updated_at) values (?, ?, ?, 'content', 'page', 'public', '', 0, 'active', 1, ?, ?)",
  ).bind(page.moduleId, page.key, page.key, now, now).run();
  await database.prepare(
    "insert into cms_pages (id, module_id, route_prefix, route_key, route_path, template_key, content_json, status, created_at, updated_at) values (?, ?, '', ?, ?, 'page', '{}', 'active', ?, ?)",
  ).bind(page.pageId, page.moduleId, page.path, page.path, now, now).run();
  const layout = await installEntityFixture(database, page.moduleId, { key: page.key, entryProperties });
  await database.prepare(
    `insert into "${layout.table}" (id, module_id, page_id, sort_order, status, revision, created_at, updated_at) values (?, ?, ?, 0, 'active', 1, ?, ?)`,
  ).bind(page.entryId, page.moduleId, page.pageId, now, now).run();
}

async function insertChatLink(database: Database, id: string, href: string) {
  const now = "2026-01-01T00:00:00.000Z";
  const existing = await database.prepare("select id from cms_asset_sources where provider_key='site-link' limit 1").first<{ id: string }>();
  const sourceId = existing?.id ?? crypto.randomUUID();
  if (!existing) {
    await database.prepare(
      "insert into cms_asset_sources (id, key, label, provider_key, resource_driver_key, directory_driver_key, connection_key, config_json, sort_order, status, revision, created_at, updated_at) values (?, 'site-link', 'Link', 'site-link', 'site-link', 'asset-virtual', null, '{}', 1, 'active', 1, ?, ?)",
    ).bind(sourceId, now, now).run();
  }
  await database.prepare(
    "insert into cms_asset_resource_extensions (id, source_id, resource_id, title, alt, remark, asset_type, content_type, width, height, duration_seconds, published_at, poster_extension_id, status, revision, created_at, updated_at) values (?, ?, ?, 'Hours', null, null, 'link', null, null, null, null, null, null, 'active', 1, ?, ?)",
  ).bind(id, sourceId, href, now, now).run();
}

async function insertChatImage(database: Database, assetId: string, deliveryPath: string) {
  const now = "2026-01-01T00:00:00.000Z";
  const sourceId = crypto.randomUUID();
  const entryId = crypto.randomUUID();
  await database.prepare(
    "insert into cms_asset_sources (id, key, label, provider_key, resource_driver_key, directory_driver_key, connection_key, config_json, sort_order, status, revision, created_at, updated_at) values (?, ?, ?, ?, ?, ?, null, ?, ?, 'active', 1, ?, ?)",
  ).bind(sourceId, "storage", "Storage", "storage", "storage-entry", "storage-directory", "{}", 0, now, now).run();
  await database.prepare(
    "insert into storage_entries (id,storage_key,entry_kind,object_key,mount_key,logical_path,delivery_path,visibility,asset_type,asset_state,created_at,updated_at,deleted_at) values (?,'default','file',?,?,?,?,?,?,?,?,?,null)",
  ).bind(entryId, crypto.randomUUID(), siteStorageMountKey(), deliveryPath, deliveryPath, "public", "image", "ready", now, now).run();
  await database.prepare(
    "insert into cms_asset_resource_extensions (id, source_id, resource_id, title, alt, asset_type, content_type, width, height, duration_seconds, published_at, poster_extension_id, status, revision, created_at, updated_at) values (?, ?, ?, null, null, 'image', 'image/webp', null, null, null, null, null, 'active', 1, ?, ?)",
  ).bind(assetId, sourceId, entryId, now, now).run();
}

async function insertSite(database: Database, host = "chat.example") {
  const site = await createCmsSiteService(database).create({
    defaultLocale: "zh",
    supportedLocales: ["zh", "en"],
    defaultCurrency: "cny",
    domains: [{ host, canonicalPolicy: "independent" }],
  });
  return site.id;
}

async function openDatabase() {
  const directory = await mkdtemp(join(tmpdir(), "sitenera-chat-"));
  const Sqlite = await loadSqliteConstructor();
  const database = createSqliteDatabase(join(directory, "chat.sqlite"), Sqlite);
  database.execute(renderSqlSchema([...cmsTables, translationSourceIntentTable, ...configTables, ...chatTables, ...storageTables]));
  return {
    database: database as Database,
    async close() {
      database.close();
      await rm(directory, { recursive: true, force: true });
    },
  };
}
