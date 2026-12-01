import { log } from "@platform/log/index.ts";
import { fromExpression } from "@platform/database/clauses.ts";
import { orm } from "@platform/database/builder.ts";
import { expr } from "@platform/database/expression.ts";
import type { AI, AIContext, AIRunResult, AICatalog, AICatalogAgent, AITextMessage } from "../../common/ai/contracts.ts";
import { AIError } from "../../common/ai/service.ts";
import type { Config } from "../../common/config/contracts.ts";
import { emailPurposes, type Email } from "../../common/email/contracts.ts";
import type { Database } from "@platform/capability/contracts.ts";
import { isDatabaseConstraintError } from "../../common/database/error.ts";
import { rewriteStoredStorageUrl } from "../../common/storage/service.ts";
import { cmsSiteOwnerId, listPublicEntryModuleKeys, publicEntrySourceLocale, readPublicPageIdentity } from "../cms/service.ts";
import {
  isChatMessageType,
  isMessageId,
  isPublicMessage,
  libraryMarker,
  chatStoredJsonLimit,
  normalizeCardContent,
  presentCard,
  applySpokenCard,
  validateSubmission,
  type ChatMessageContent,
  type ChatMessageType,
  type ChatPublicMessage,
  type ChatSubmissionPayload,
} from "./cards.ts";
import { ChatError, chatFailureReason } from "./errors.ts";
import { chatMark, type ChatMark } from "./mark.ts";
import { chatPlaceChangedNote, chatToolInstructions } from "./ai.ts";
import { keywordList, normalizeKnowledgeContent, queryTokens } from "./knowledge.ts";
import { createCardMarkerParser } from "./marker.ts";
import {
  assertChatSite,
  chatSiteKey,
  keywordsOrThrow,
  readChatSite,
  readChatSiteSnapshot,
  removeChatSiteStatements,
  writeChatSite,
  type ChatConfiguredPart,
  type ChatSiteConfig,
} from "./settings.ts";
import { chatLocale, chatPath, chatSupportAgent } from "./transcript.ts";

export { chatSupportAgent, chatSupportInstructions } from "./transcript.ts";
export { chatAgentTools } from "./settings.ts";
export { chatAIToolKeys, chatAITools } from "./ai.ts";

export async function discardChatSite(database: Database) {
  const db = orm(database);
  await database.batch([
    db.table("config_records").where("key", chatSiteKey()).delete().statement(),
    db.table("chat_preview_sessions").deleteFrom().statement(),
    ...removeChatSiteStatements(database),
  ]);
}

export type ChatVisitorEvent =
  | { readonly event: "text"; readonly text: string; readonly turnId: string }
  | { readonly event: "card"; readonly id: string; readonly card: ChatPublicMessage; readonly turnId: string }
  | { readonly event: "status"; readonly name: string; readonly phase: "start" | "end"; readonly failed?: true }
  | { readonly event: "done" }
  | { readonly event: "error"; readonly message: string; readonly turnId?: string; readonly diagnostic?: ChatFailureDiagnostic };

type ChatFailureDiagnostic = Readonly<{
  stage: "instructions" | "before-tool" | "tool" | "after-tool" | "reply" | "persist";
  reason: string;
  status?: number;
}>;

export type ChatTranscriptMessage = Readonly<{
  id: string;
  turnId: string;
  seq: number;
  role: "user" | "assistant";
  kind: "text" | "card";
  text: string;
  card?: ChatPublicMessage & {
    answers?: readonly { readonly label: string; readonly value: string }[];
  };
  createdAt: string;
}>;

type ConversationRow = Readonly<{
  id: string;
  locale: string;
  page_path: string;
}>;

type MessageRow = Readonly<{
  id: string;
  turn_id: string;
  seq: number;
  role: "user" | "assistant";
  kind: "text" | "card";
  content: string;
  card_json: string;
  created_at: string;
}>;

export async function openChatTicket(
  database: Database,
  config: Config,
  input: Readonly<{ siteId: string; locale?: string; path?: string; ticket?: string; greet?: boolean; store?: boolean; publicStorageBase?: string; mode?: "development" | "production" | "test" }>,
) {
  const settings = await readChatSite(config, input.siteId);
  const existing = input.ticket ? await findConversation(database, input.siteId, input.ticket) : undefined;
  // Stale browser tickets (dev DB reset, site switch) must open a fresh conversation.
  if (existing) {
    return {
      ticket: input.ticket!,
      greetings: [],
      options: settings.options.map((option) => ({ id: option.id, title: option.title })),
      messages: await readTranscript(database, input.siteId, existing.id, input.publicStorageBase),
    };
  }
  // Opening the window only previews greetings. The row is written on the first message or option.
  if (input.store === false) {
    const greetings = input.greet === false ? [] : await previewParts(database, input.siteId, settings.greetings, input.publicStorageBase);
    return {
      ticket: "",
      greetings,
      options: settings.options.map((option) => ({ id: option.id, title: option.title })),
      messages: greetings,
    };
  }
  const ticket = createToken();
  const conversationId = crypto.randomUUID();
  const now = new Date().toISOString();
  const locale = chatLocale(input.locale);
  const path = chatPath(input.path);
  const place = await conversationPlace(database, path);
  const db = orm(database);
  await db
    .table("chat_conversations")
    .insert({
      id: conversationId,
      token_hash: await sha256Hex(ticket),
      locale,
      page_path: path,
      module_id: place.moduleId,
      entry_id: place.entryId,
      page_id: place.pageId,
      created_at: now,
      updated_at: now,
    })
    .run();
  const turnId = crypto.randomUUID();
  const greetings = input.greet === false ? [] : await writeParts(database, {
    siteId: input.siteId,
    conversationId,
    turnId,
    role: "assistant",
    parts: settings.greetings,
    seq: 0,
    publicStorageBase: input.publicStorageBase,
  });
  return {
    ticket,
    greetings,
    options: settings.options.map((option) => ({ id: option.id, title: option.title })),
    messages: greetings,
  };
}

export async function answerChatOption(
  database: Database,
  config: Config,
  input: Readonly<{ siteId: string; ticket: string; optionId: string; publicStorageBase?: string }>,
) {
  const conversation = await requireConversation(database, input.siteId, input.ticket);
  const settings = await readChatSite(config, input.siteId);
  const option = settings.options.find((item) => item.id === input.optionId);
  if (!option) throw new ChatError(404, "chat_option", "Option was not found");
  const turnId = crypto.randomUUID();
  const seq = await nextSeq(database, conversation.id);
  await insertMessage(database, {
    siteId: input.siteId,
    conversationId: conversation.id,
    turnId,
    seq,
    role: "user",
    kind: "text",
    content: option.title,
    cardJson: "",
  });
  const replies = await writeParts(database, {
    siteId: input.siteId,
    conversationId: conversation.id,
    turnId,
    role: "assistant",
    parts: option.reply,
    seq,
    publicStorageBase: input.publicStorageBase,
  });
  await touch(database, conversation.id);
  return { messages: replies.length ? [{ ...userMessage(option.title, turnId, seq), createdAt: replies[0]!.createdAt }, ...replies] : [] };
}

export async function beginChatMessage(
  database: Database,
  input: Readonly<{ siteId: string; ticket: string; content: string; locale?: string; path?: string; mode?: "development" | "production" | "test" }>,
) {
  const conversation = await requireConversation(database, input.siteId, input.ticket);
  const turnId = crypto.randomUUID();
  const seq = await nextSeq(database, conversation.id);
  await insertMessage(database, {
    siteId: input.siteId,
    conversationId: conversation.id,
    turnId,
    seq,
    role: "user",
    kind: "text",
    content: input.content,
    cardJson: "",
  });
  const path = input.path ? chatPath(input.path) : "";
  const locale = input.locale ? chatLocale(input.locale) : "";
  const placeChanged = Boolean(path && path !== conversation.page_path);
  if (placeChanged) {
    const place = await conversationPlace(database, path);
    const db = orm(database);
    await db
      .table("chat_conversations")
      .where("id", conversation.id)
      .update({
        page_path: path,
        locale: locale || conversation.locale,
        module_id: place.moduleId,
        entry_id: place.entryId,
        page_id: place.pageId,
        updated_at: new Date().toISOString(),
      })
      .run();
  }
  return { conversationId: conversation.id, turnId, seq, locale: chatLocale(input.locale ?? conversation.locale), placeChanged };
}

async function conversationPlace(database: Database, path: string) {
  const place = await readPublicPageIdentity(database, path);
  return {
    moduleId: place?.moduleId ?? null,
    entryId: place?.entryId ?? null,
    pageId: place?.pageId ?? null,
  };
}

function withPlaceChange(messages: AITextMessage[], changed: boolean): AITextMessage[] {
  if (!changed) return messages;
  const next = messages.map((message) => ({ ...message }));
  for (let index = next.length - 1; index >= 0; index -= 1) {
    const message = next[index];
    if (message?.role !== "user") continue;
    next[index] = { ...message, content: `${message.content}\n${chatPlaceChangedNote}` };
    return next;
  }
  return next;
}

export async function* streamChatReply(
  database: Database,
  ai: Pick<AI, "stream">,
  input: Readonly<{
    siteId: string;
    conversationId: string;
    turnId: string;
    seq: number;
    locale: string;
    config: Config;
    placeChanged?: boolean;
    signal?: AbortSignal;
    publicStorageBase?: string;
    diagnostics?: boolean;
  }>,
): AsyncIterable<ChatVisitorEvent> {
  const history = withPlaceChange(
    await modelMessages(database, input.siteId, input.conversationId, await messageRows(database, input.conversationId)),
    input.placeChanged === true,
  );
  let seq = input.seq;
  yield* renderChatReply(database, ai, {
    ...input,
    history,
    context: { siteId: input.siteId, locale: input.locale, conversationId: input.conversationId },
    async append(message) {
      await insertMessage(database, {
        id: message.id,
        siteId: input.siteId,
        conversationId: input.conversationId,
        turnId: input.turnId,
        seq: ++seq,
        role: "assistant",
        kind: message.kind,
        content: message.card?.id ?? message.text,
        cardJson: message.card ? JSON.stringify(message.card) : "",
      });
    },
    finish: () => touch(database, input.conversationId),
  });
}

export async function* renderChatReply(
  database: Database,
  ai: Pick<AI, "stream">,
  input: Readonly<{
    siteId: string;
    turnId: string;
    config: Config;
    history: readonly AITextMessage[];
    context: AIContext;
    recordUsage?: boolean;
    signal?: AbortSignal;
    publicStorageBase?: string;
    diagnostics?: boolean;
    append(message: Pick<ChatTranscriptMessage, "id" | "kind" | "text" | "card">): Promise<void> | void;
    finish?(): Promise<void>;
  }>,
): AsyncIterable<ChatVisitorEvent> {
  const allowed = new Set<string>();
  const files = new Map<string, string>();
  const sources = new Map<string, { href: string; title: string }>();
  const parser = createCardMarkerParser(() => allowed, files, sources);
  let buffer = "";
  const persistText = async () => {
    const text = buffer.slice(0, 8_000);
    buffer = "";
    if (!text) return;
    await input.append({ id: crypto.randomUUID(), kind: "text", text });
  };
  const take = async (piece: { type: "text"; text: string } | { type: "card"; id: string; spoken?: Readonly<Record<string, unknown>> }) => {
    if (piece.type === "text") {
      buffer += piece.text;
      return { event: "text", text: piece.text, turnId: input.turnId } as const;
    }
    await persistText();
    if (!allowed.has(piece.id)) return undefined;
    const loaded = await loadCard(database, input.siteId, piece.id, input.publicStorageBase);
    if (!loaded) return undefined;
    const spoken = piece.spoken ? applySpokenCard(loaded, piece.spoken) : loaded;
    const card = JSON.stringify(spoken).length <= chatStoredJsonLimit ? spoken : loaded;
    const cardJson = JSON.stringify(card);
    if (cardJson.length > chatStoredJsonLimit) return undefined;
    const id = crypto.randomUUID();
    await input.append({ id, kind: "card", text: "", card });
    return { event: "card", id, card, turnId: input.turnId } as const;
  };
  let stage: ChatFailureDiagnostic["stage"] = "instructions";
  let activeTools = 0;
  try {
    const instructions = await replyInstructions(database, input.config, input.siteId);
    stage = "before-tool";
    for await (const event of ai.stream({
      agent: chatSupportAgent,
      messages: input.history,
      instructions,
      context: { ...input.context, contentSearchLocale: "source" },
      ...(input.recordUsage === false ? { recordUsage: false } : {}),
      ...(input.signal ? { signal: input.signal } : {}),
    })) {
      if (event.type === "reasoning") continue;
      if (event.type === "tool-start") {
        activeTools++;
        stage = "tool";
        yield { event: "status", name: event.key, phase: "start" };
        continue;
      }
      if (event.type === "tool-end") {
        collectReplyReferences(event.key, event.output, files, sources, allowed);
        activeTools = Math.max(0, activeTools - 1);
        stage = activeTools ? "tool" : "after-tool";
        const failed = event.output && typeof event.output === "object" && "error" in event.output && typeof event.output.error === "string";
        yield { event: "status", name: event.key, phase: "end", ...(failed ? { failed: true } : {}) };
        continue;
      }
      if (event.type === "text") {
        stage = "reply";
        for (const piece of parser.push(event.text)) {
          const next = await take(piece);
          if (next) yield next;
        }
        continue;
      }
      stage = "persist";
      for (const piece of parser.finish()) {
        const next = await take(piece);
        if (next) yield next;
      }
      await persistText();
      await input.finish?.();
      yield { event: "done" };
    }
  } catch (error) {
    const diagnostic = { stage, ...chatFailureReason(error) };
    if (!input.signal?.aborted) log.warn({ module: "chat", feature: "reply", message: JSON.stringify({ turnId: input.turnId, ...diagnostic }) });
    try {
      for (const piece of parser.finish()) {
        const next = await take(piece);
        if (next) yield next;
      }
      await persistText();
    } catch {
      // The visitor already has the error below.
    }
    yield { event: "error", message: "The assistant is unavailable", ...(input.diagnostics ? { turnId: input.turnId, diagnostic } : {}) };
  }
}

type ChatFormNotification = Readonly<{
  config: () => Promise<Pick<Config, "get">>;
  email: () => Promise<Pick<Email, "send">>;
}>;

export async function submitChatCard(
  database: Database,
  input: Readonly<{ siteId: string; ticket: string; id: string; recordId?: string; path?: string; locale?: string; values: unknown }>,
  notification?: ChatFormNotification,
) {
  const conversation = await requireConversation(database, input.siteId, input.ticket);
  const loaded = await loadStoredMessage(database, input.siteId, input.id);
  if (!loaded || loaded.content.type !== "form") throw new ChatError(404, "chat_message", "Message was not found");
  const occurrence = await openOccurrence(database, conversation.id, loaded.id, input.recordId);
  const payload = await acceptSubmission(database, conversation.id, loaded, input.values, occurrence.card);
  if (!payload || payload.kind !== "form") throw new ChatError(400, "chat_submission", "Form values are invalid");
  const encoded = JSON.stringify(payload);
  if (encoded.length > chatStoredJsonLimit) throw new ChatError(400, "chat_submission", "Form values are invalid");
  const now = new Date().toISOString();
  const submissionId = await recordSubmission(database, {
    conversationId: conversation.id,
    recordId: occurrence.recordId,
    messageId: loaded.id,
    seq: occurrence.seq,
    turnId: occurrence.turnId,
    kind: "form",
    payload: encoded,
    path: input.path,
    locale: input.locale,
    createdAt: now,
  });
  try {
    if (occurrence.seq != null) {
      await backupAnswer(database, occurrence.recordId, loaded.id, (card) => (
        card.type === "form" ? { ...card, submitted: true, answers: payload.fields } : card
      ));
    }
    const turnId = occurrence.turnId || crypto.randomUUID();
    const seq = await nextSeq(database, conversation.id);
    await insertMessage(database, {
      siteId: input.siteId,
      conversationId: conversation.id,
      turnId,
      seq,
      role: "assistant",
      kind: "text",
      content: "Received.",
      cardJson: "",
    });
    await touch(database, conversation.id);
    return {
      message: {
        id: "",
        turnId,
        seq,
        role: "assistant" as const,
        kind: "text" as const,
        text: "Received.",
        createdAt: now,
      },
    };
  } finally {
    if (notification) await notifyChatForm(notification, input.siteId, submissionId, payload);
  }
}

async function notifyChatForm(
  notification: ChatFormNotification,
  siteId: string,
  submissionId: string,
  payload: Extract<ChatSubmissionPayload, { kind: "form" }>,
) {
  try {
    const { formEmail } = await readChatSite(await notification.config(), siteId);
    if (!formEmail.enabled) return;
    const template = formEmail.template ?? {
      subject: "New chat form submission",
      text: "Reference: {{reference}}\n\n{{fields}}",
      html: "<p>Reference: {{reference}}</p><p>{{fields}}</p>",
    };
    const answers = payload.fields;
    const fields = answers.map(({ label, value }) => `${label}: ${value}`).join("\n\n");
    const render = (source: string, mode: "subject" | "text" | "html") =>
      source.replace(/{{(reference|fields(?:\.([1-9]\d*))?)}}/g, (_, token, position) => {
        const value = token === "reference" ? submissionId : position ? answers[Number(position) - 1]?.value ?? "" : fields;
        if (mode === "subject") return value.replace(/\s+/g, " ").trim();
        return mode === "html" ? chatEmailHtml(value) : value;
      });
    const text = render(template.text, "text");
    await (await notification.email()).send({
      purpose: emailPurposes.chatFormAdmin,
      to: { email: formEmail.recipient },
      subject: render(template.subject, "subject").slice(0, 998).trim() || "New chat form submission",
      text,
      html: template.html ? render(template.html, "html") : `<p>${chatEmailHtml(text)}</p>`,
    });
  } catch {
    log.warn({ module: "chat", feature: "form-email", message: `Chat form email failed for submission ${submissionId}` });
  }
}

function chatEmailHtml(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&#39;").replace(/\r\n|\r|\n/g, "<br>");
}

export async function chooseChatCard(
  database: Database,
  input: Readonly<{ siteId: string; ticket: string; id: string; recordId?: string; path?: string; locale?: string; value?: string; values?: readonly string[] }>,
) {
  const conversation = await requireConversation(database, input.siteId, input.ticket);
  const loaded = await loadStoredMessage(database, input.siteId, input.id);
  if (!loaded || loaded.content.type !== "choice") throw new ChatError(404, "chat_message", "Message was not found");
  const occurrence = await openOccurrence(database, conversation.id, loaded.id, input.recordId);
  const submitted = loaded.content.selection === "multiple" ? input.values ?? null : input.value;
  const payload = submitted === null ? undefined : await acceptSubmission(database, conversation.id, loaded, submitted, occurrence.card);
  if (!payload || payload.kind !== "choice") throw new ChatError(400, "chat_choice", "Option was not found");
  const encoded = JSON.stringify(payload);
  await recordSubmission(database, {
    conversationId: conversation.id,
    recordId: occurrence.recordId,
    messageId: loaded.id,
    seq: occurrence.seq,
    turnId: occurrence.turnId,
    kind: "choice",
    payload: encoded,
    path: input.path,
    locale: input.locale,
    createdAt: new Date().toISOString(),
  });
  if (occurrence.seq != null) {
    await backupAnswer(database, occurrence.recordId, loaded.id, (card) => {
      if (card.type !== "choice") return card;
      if ("labels" in payload) return { ...card, selected: payload.labels };
      return { ...card, selected: payload.value };
    });
  }
  return "labels" in payload ? { recorded: true, labels: payload.labels } : { recorded: true, value: payload.value };
}

export async function listChatConversations(
  database: Database,
  _siteId: string,
  input: Readonly<{ offset: number; limit: number; path?: string; locale?: string; keyword?: string; mark?: ChatMark }>,
) {
  const scope: string[] = [];
  const scopeValues: unknown[] = [];
  if (input.path) {
    scope.push("instr(lower(page_path), ?) > 0");
    scopeValues.push(input.path.toLowerCase());
  }
  if (input.locale) {
    scope.push("instr(lower(locale), ?) > 0");
    scopeValues.push(input.locale.toLowerCase());
  }
  if (input.keyword) {
    scope.push(
      `exists (
        select 1 from chat_messages
        where chat_messages.conversation_id = chat_conversations.id
          and (instr(lower(chat_messages.content), ?) > 0 or instr(lower(chat_messages.card_json), ?) > 0)
      )`,
    );
    const keyword = input.keyword.toLowerCase();
    scopeValues.push(keyword, keyword);
  }
  const predicates = input.mark ? [...scope, "mark = ?"] : scope;
  const values = input.mark ? [...scopeValues, input.mark] : scopeValues;
  const where = predicates.length ? `where ${predicates.join(" and ")}` : "";
  const scopeWhere = scope.length ? `where ${scope.join(" and ")}` : "";
  const db = orm(database);
  const [rows, count, marks] = await Promise.all([
    db
      .table(
        fromExpression(`chat_conversations
               ${where}`),
      )
      .selectRaw(
        "id, locale, page_path, mark, created_at, updated_at,\n        (select count(*) from chat_messages where conversation_id = chat_conversations.id) as message_count,\n        (select count(*) from chat_messages where conversation_id = chat_conversations.id and role = 'user') as question_count",
      )
      .orderByRaw("updated_at desc")
      .limitRaw("?")
      .offsetRaw("?")
      .statement(...values, input.limit, input.offset)
      .all<{
        id: string;
        locale: string;
        page_path: string;
        mark: string;
        created_at: string;
        updated_at: string;
        message_count: number;
        question_count: number;
      }>(),
    db
      .table(fromExpression(`chat_conversations ${where}`))
      .selectRaw("count(*) as count")
      .statement(...values)
      .first<{ count: number }>(),
    countChatMarks(database, "chat_conversations", scopeWhere, scopeValues),
  ]);
  return {
    items: rows.results.map((row) => ({
      id: row.id,
      locale: row.locale,
      path: row.page_path,
      mark: chatMark(row.mark),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      messageCount: Number(row.message_count),
      questionCount: Number(row.question_count),
    })),
    total: Number(count?.count ?? 0),
    marks,
  };
}

export async function markChatConversation(database: Database, _siteId: string, id: string, mark: ChatMark) {
  const db = orm(database);
  const row = await db.table("chat_conversations").select("id").where("id", id).first<{ id: string }>();
  if (!row) throw new ChatError(404, "chat_conversation", "Conversation was not found");
  await db.table("chat_conversations").where("id", id).update({ mark }).run();
  return { id, mark };
}

export async function markChatSubmission(database: Database, _siteId: string, id: string, mark: ChatMark) {
  const db = orm(database);
  const row = await db.table("chat_submissions").select("id").where("id", id).first<{ id: string }>();
  if (!row) throw new ChatError(404, "chat_submission", "Submission was not found");
  await db.table("chat_submissions").where("id", id).update({ mark }).run();
  return { id, mark };
}

export async function deleteChatSubmission(database: Database, _siteId: string, id: string) {
  const db = orm(database);
  await db.table("chat_submissions").where("id", id).delete().run();
  return { deleted: true };
}

export async function deleteChatConversation(database: Database, _siteId: string, id: string) {
  const db = orm(database);
  await database.batch([
    db.table("chat_submissions").where("conversation_id", id).delete().statement(),
    db.table("chat_messages").where("conversation_id", id).delete().statement(),
    db.table("chat_conversations").where("id", id).delete().statement(),
  ]);
  return { deleted: true };
}

export async function readChatConversation(database: Database, siteId: string | undefined, conversationId: string, publicStorageBase?: string) {
  const db = orm(database);
  const row = await db
    .table("chat_conversations")
    .select(
      "id",
      "locale",
      "page_path",
      "module_id",
      "entry_id",
      "page_id",
      "mark",
      "created_at",
      "updated_at",
    )
    .where("id", conversationId)
    .first<{
      id: string;
      locale: string;
      page_path: string;
      module_id: string | null;
      entry_id: string | null;
      page_id: string | null;
      mark: string;
      created_at: string;
      updated_at: string;
    }>();
  if (!row) throw new ChatError(404, "chat_conversation", "Conversation was not found");
  return {
    id: row.id,
    locale: row.locale,
    path: row.page_path,
    moduleId: row.module_id,
    entryId: row.entry_id,
    pageId: row.page_id,
    mark: chatMark(row.mark),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    messages: await readTranscript(database, siteId, conversationId, publicStorageBase),
  };
}

export async function listChatSubmissions(
  database: Database,
  _siteId: string,
  input: Readonly<{ offset: number; limit: number; messageId?: string; kind?: string; keyword?: string; mark?: ChatMark }>,
) {
  const scope: string[] = [];
  const scopeValues: unknown[] = [];
  if (input.messageId) {
    scope.push("instr(lower(message_id), ?) > 0");
    scopeValues.push(input.messageId.toLowerCase());
  }
  if (input.kind === "choice" || input.kind === "form") {
    scope.push("kind = ?");
    scopeValues.push(input.kind);
  }
  if (input.keyword) {
    const keyword = input.keyword.toLowerCase();
    scope.push(`(
      (kind = 'choice' and (
        instr(lower(coalesce(json_extract(payload_json, '$.value'), '')), ?) > 0
        or instr(lower(coalesce(json_extract(payload_json, '$.label'), '')), ?) > 0
        or instr(lower(coalesce(json_extract(payload_json, '$.labels'), '')), ?) > 0
      ))
      or (kind = 'form' and exists (
        select 1 from json_each(json_extract(payload_json, '$.fields')) as field
        where instr(lower(coalesce(json_extract(field.value, '$.label'), '')), ?) > 0
          or instr(lower(coalesce(json_extract(field.value, '$.value'), '')), ?) > 0
      ))
    )`);
    scopeValues.push(keyword, keyword, keyword, keyword, keyword);
  }
  const predicates = input.mark ? [...scope, "mark = ?"] : scope;
  const values = input.mark ? [...scopeValues, input.mark] : scopeValues;
  const where = predicates.length ? `where ${predicates.join(" and ")}` : "";
  const scopeWhere = scope.length ? `where ${scope.join(" and ")}` : "";
  const db = orm(database);
  const [rows, count, marks] = await Promise.all([
    db
      .table(
        fromExpression(`chat_submissions
               ${where}`),
      )
      .selectRaw("id, conversation_id, message_id, kind, payload_json, mark, created_at, page_path, locale")
      .orderByRaw("created_at desc")
      .limitRaw("?")
      .offsetRaw("?")
      .statement(...values, input.limit, input.offset)
      .all<{
        id: string;
        conversation_id: string;
        message_id: string;
        kind: string;
        payload_json: string;
        mark: string;
        created_at: string;
        page_path: string | null;
        locale: string | null;
      }>(),
    db
      .table(fromExpression(`chat_submissions ${where}`))
      .selectRaw("count(*) as count")
      .statement(...values)
      .first<{ count: number }>(),
    countChatMarks(database, "chat_submissions", scopeWhere, scopeValues),
  ]);
  return {
    items: rows.results.flatMap((row) => {
      const payload = submissionPayload(row.kind, row.payload_json);
      if (!payload) return [];
      return [{
        id: row.id,
        conversationId: row.conversation_id,
        messageId: row.message_id,
        kind: payload.kind,
        payload,
        mark: chatMark(row.mark),
        createdAt: row.created_at,
        pagePath: row.page_path,
        locale: row.locale,
      }];
    }),
    total: Number(count?.count ?? 0),
    marks,
  };
}

async function countChatMarks(
  database: Database,
  table: "chat_conversations" | "chat_submissions",
  where: string,
  values: readonly unknown[],
) {
  const db = orm(database);
  const listed = await db
    .table(fromExpression(`${table} ${where}`))
    .selectRaw("mark, count(*) as count")
    .groupByRaw("mark")
    .statement(...values)
    .all<{ mark: string; count: number }>();
  const marks: Record<ChatMark, number> = { pending: 0, useful: 0, spam: 0 };
  for (const row of listed.results ?? []) {
    const count = Number(row.count);
    if (Number.isFinite(count) && count > 0) marks[chatMark(row.mark)] += count;
  }
  return marks;
}

export async function listChatMessages(
  database: Database,
  _siteId: string,
  input: Readonly<{ offset: number; limit: number; keyword?: string; kind?: string; type?: string }>,
) {
  const predicates: string[] = [];
  const values: unknown[] = [];
  if (input.keyword) {
    predicates.push("(instr(lower(replace(keywords, ',', ' ')), ?) > 0 or instr(lower(remark), ?) > 0 or instr(lower(prompt), ?) > 0 or instr(lower(content_json), ?) > 0)");
    const keyword = input.keyword.toLowerCase();
    values.push(keyword, keyword, keyword, keyword);
  }
  if (input.kind) {
    predicates.push("kind = ?");
    values.push(input.kind);
  }
  if (input.type) {
    predicates.push("message_type = ?");
    values.push(input.type);
  }
  const where = predicates.length ? `where ${predicates.join(" and ")}` : "";
  const db = orm(database);
  const [rows, count] = await Promise.all([
    db
      .table(
        fromExpression(`chat_library
               ${where}`),
      )
      .selectRaw("id, remark, prompt, keywords, kind, message_type, content_json, updated_at")
      .orderByRaw("updated_at desc")
      .limitRaw("?")
      .offsetRaw("?")
      .statement(...values, input.limit, input.offset)
      .all<LibraryStoredRow>(),
    db
      .table(fromExpression(`chat_library ${where}`))
      .selectRaw("count(*) as count")
      .statement(...values)
      .first<{ count: number }>(),
  ]);
  return {
    items: rows.results.flatMap((row) => {
      const item = presentLibraryRow(row);
      return item ? [item] : [];
    }),
    total: Number(count?.count ?? 0),
  };
}

export async function resolveChatMessages(
  database: Database,
  _siteId: string,
  ids: readonly string[],
  kind?: string,
) {
  const uniqueIds = [...new Set(ids)];
  if (uniqueIds.length < 1 || uniqueIds.length > 100 || uniqueIds.some((id) => !isMessageId(id))) {
    throw new ChatError(400, "chat_message", "Message is invalid");
  }
  if (kind !== undefined && kind !== "knowledge" && kind !== "message") {
    throw new ChatError(400, "chat_message", "Message is invalid");
  }
  const db = orm(database);
  const rows = await db
    .table("chat_library")
    .selectRaw("id, remark, prompt, keywords, kind, message_type, content_json, updated_at")
    .whereRaw(`id in (${uniqueIds.map(() => "?").join(",")})${kind ? " and kind = ?" : ""}`)
    .statement(...uniqueIds, ...(kind ? [kind] : []))
    .all<LibraryStoredRow>();
  const found = new Map(rows.results.flatMap((row) => {
    const item = presentLibraryRow(row);
    return item ? [[item.id, item] as const] : [];
  }));
  return uniqueIds.flatMap((id) => {
    const item = found.get(id);
    return item ? [item] : [];
  });
}

export async function previewChatMessage(database: Database, siteId: string, id: string, publicStorageBase?: string) {
  const loaded = await loadStoredMessage(database, siteId, id);
  if (!loaded) throw new ChatError(404, "chat_message", "Message was not found");
  return { card: await presentCard(database, siteId, loaded.id, loaded.type, loaded.content, publicStorageBase) ?? null };
}

export async function saveChatMessage(
  database: Database,
  input: Readonly<{
    siteId?: string;
    id?: string;
    keywords: string;
    type: string;
    content: unknown;
    kind?: string;
    remark?: string;
    prompt?: string;
  }>,
) {
  await assertChatSite(database, input.siteId);
  const kind = input.kind ?? "message";
  if ((input.id !== undefined && !isMessageId(input.id)) || (kind !== "knowledge" && kind !== "message")) {
    throw new ChatError(400, "chat_message", "Message is invalid");
  }
  const remark = libraryNote(input.remark, 500);
  const prompt = libraryNote(input.prompt, 4_000);
  if (remark === undefined || prompt === undefined) throw new ChatError(400, "chat_message", "Message is invalid");
  const keywords = keywordsOrThrow(input.keywords);
  const encoded = encodedLibraryContent(kind, input.type, input.content);
  const now = new Date().toISOString();
  if (input.id) {
    const db = orm(database);
    const updated = await db
      .table("chat_library")
      .where("id", input.id)
      .update({
        remark,
        prompt,
        keywords,
        kind,
        message_type: input.type,
        content_json: encoded,
        updated_at: now,
      })
      .run();
    if (!Number(updated.rowsWritten)) throw new ChatError(404, "chat_message", "Message was not found");
    return { id: input.id };
  }
  const id = crypto.randomUUID();
  const db = orm(database);
  await db
    .table("chat_library")
    .insert({
      id,
      remark,
      prompt,
      keywords,
      kind,
      message_type: input.type,
      content_json: encoded,
      created_at: now,
      updated_at: now,
    })
    .run();
  return { id };
}

export async function deleteChatMessage(database: Database, _siteId: string | undefined, id: string) {
  const db = orm(database);
  await db.table("chat_library").where("id", id).delete().run();
  return { deleted: true };
}

export async function readAdminChatSettings(
  config: Pick<Config, "get">,
  siteId: string | undefined,
  ai: Pick<AI, "describe">,
) {
  const [settings, viewed] = await Promise.all([
    readChatSite(config, siteId),
    readChatSupportAgent(ai),
  ]);
  return presentChatSettings(settings, viewed);
}

export async function writeAdminChatSettings(
  config: Pick<Config, "get" | "set">,
  siteId: string | undefined,
  value: unknown,
  ai: Pick<AI, "describe" | "updateAgent">,
) {
  const patch = value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
  const agentPatch = chatAgentPatch(patch);
  const sitePatch = patch.greetings !== undefined || patch.options !== undefined || patch.context !== undefined || patch.formEmail !== undefined;
  const savedAgent = agentPatch ? await saveChatSupportAgent(ai, agentPatch) : undefined;
  let snapshot = await readChatSiteSnapshot(config, siteId);
  let settings = snapshot.settings;
  if (sitePatch) {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      if (attempt > 0) snapshot = await readChatSiteSnapshot(config, siteId);
      const current = snapshot.settings;
      const merged = {
        greetings: patch.greetings !== undefined ? patch.greetings : current.greetings,
        options: patch.options !== undefined ? patch.options : current.options,
        formEmail: patch.formEmail !== undefined ? patch.formEmail : current.formEmail,
        context: patch.context !== undefined ? patch.context : current.context,
      };
      try {
        settings = await writeChatSite(config, siteId, merged, snapshot.version);
        break;
      } catch (error) {
        const stale = error instanceof Error && error.message === "Config version is stale";
        if (!stale || attempt === 3) {
          if (stale) throw new ChatError(409, "chat_settings", "Chat settings changed; try again");
          throw error;
        }
      }
    }
  }
  const viewed = savedAgent ?? await readChatSupportAgent(ai);
  return presentChatSettings(settings, viewed);
}

export async function prepareChatTest(database: Database, config: Config) {
  return {
    instructions: await replyInstructions(database, config, cmsSiteOwnerId),
    context: { siteId: cmsSiteOwnerId, contentSearchLocale: "source" },
    render(result: AIRunResult) {
      const files = new Map<string, string>();
      const sources = new Map<string, { href: string; title: string }>();
      const allowed = new Set<string>();
      for (const step of result.steps) {
        for (const call of step.calls) {
          collectReplyReferences(call.key, call.output, files, sources, allowed);
        }
      }
      const parser = createCardMarkerParser(() => allowed, files, sources);
      return [...parser.push(result.text), ...parser.finish()].map(piece =>
        piece.type === "text" ? piece.text : JSON.stringify({ ...piece.spoken, id: piece.id }),
      ).join("");
    },
  };
}

async function replyInstructions(database: Database, config: Config, siteId: string) {
  const [settings, sourceLocale] = await Promise.all([
    readChatSite(config, siteId),
    publicEntrySourceLocale(config),
  ]);
  const [selected, publicModules] = await Promise.all([
    selectedPrompts(database, settings.context),
    sourceLocale ? listPublicEntryModuleKeys(database) : [],
  ]);
  return [selected, chatToolInstructions(sourceLocale, publicModules)].filter((part) => part.length > 0).join("\n\n");
}

async function selectedPrompts(database: Database, parts: readonly ChatConfiguredPart[]) {
  if (!parts.length) return "";
  const db = orm(database);
  const rows = await db
    .table("chat_library")
    .selectRaw("id, prompt")
    .whereRaw(`id in (${parts.map(() => "?").join(", ")})`)
    .statement(...parts.map((part) => part.id))
    .all<{ id: string; prompt: string }>();
  const prompts = new Map(rows.results.map((row) => [row.id, row.prompt.trim()]));
  return parts.map((part) => prompts.get(part.id) ?? "").filter((prompt) => prompt.length > 0).join("\n\n");
}

function presentChatSettings(
  settings: ChatSiteConfig,
  viewed: Readonly<{ agent: AICatalogAgent; catalog: AICatalog }>,
) {
  return {
    ...settings,
    instructions: viewed.agent.instructions,
    provider: viewed.agent.provider,
    modelId: viewed.agent.modelId,
    tools: [...viewed.agent.tools],
    enabled: viewed.agent.enabled,
    maxSteps: viewed.agent.maxSteps,
    providers: viewed.catalog.providers.map((provider) => ({ key: provider.key })),
    availableTools: viewed.catalog.tools.map((tool) => ({ key: tool.key, description: tool.description })),
  };
}

type ChatAgentPatch = Readonly<{
  instructions?: string;
  provider?: string;
  modelId?: string;
  tools?: readonly string[];
  enabled?: boolean;
  maxSteps?: number;
}>;

function chatAgentPatch(patch: Record<string, unknown>): ChatAgentPatch | undefined {
  const instructions = patch.instructions === undefined ? undefined : instructionsOf(patch.instructions);
  const provider = patch.provider === undefined ? undefined : providerOf(patch.provider);
  const modelId = patch.modelId === undefined ? undefined : modelIdOf(patch.modelId);
  const tools = patch.tools === undefined ? undefined : toolsOf(patch.tools);
  const enabled = patch.enabled;
  if (enabled !== undefined && typeof enabled !== "boolean") throw new ChatError(400, "chat_settings", "Chat settings are invalid");
  const maxSteps = patch.maxSteps === undefined ? undefined : maxStepsOf(patch.maxSteps);
  if (
    instructions === undefined
    && provider === undefined
    && modelId === undefined
    && tools === undefined
    && enabled === undefined
    && maxSteps === undefined
  ) return undefined;
  return {
    ...(instructions !== undefined ? { instructions } : {}),
    ...(provider !== undefined ? { provider } : {}),
    ...(modelId !== undefined ? { modelId } : {}),
    ...(tools !== undefined ? { tools } : {}),
    ...(enabled !== undefined ? { enabled } : {}),
    ...(maxSteps !== undefined ? { maxSteps } : {}),
  };
}

function instructionsOf(value: unknown): string {
  if (typeof value !== "string") throw new ChatError(400, "chat_settings", "Chat settings are invalid");
  const text = value.trim();
  if (!text || text.length > 100_000) throw new ChatError(400, "chat_settings", "Chat settings are invalid");
  return text;
}

function providerOf(value: unknown): string {
  return boundedKey(value, 512);
}

function modelIdOf(value: unknown): string {
  return boundedKey(value, 240);
}

function boundedKey(value: unknown, limit: number): string {
  if (typeof value !== "string") throw new ChatError(400, "chat_settings", "Chat settings are invalid");
  const text = value.trim();
  if (!text || text.length > limit) throw new ChatError(400, "chat_settings", "Chat settings are invalid");
  return text;
}

function maxStepsOf(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw new ChatError(400, "chat_settings", "Chat settings are invalid");
  }
  return value;
}

function toolsOf(value: unknown): readonly string[] {
  if (!Array.isArray(value) || value.length > 32) throw new ChatError(400, "chat_settings", "Chat settings are invalid");
  const tools: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") throw new ChatError(400, "chat_settings", "Chat settings are invalid");
    const key = item.trim();
    if (!key || key.length > 512 || tools.includes(key)) throw new ChatError(400, "chat_settings", "Chat settings are invalid");
    tools.push(key);
  }
  return tools;
}

async function readChatSupportAgent(ai: Pick<AI, "describe">) {
  const catalog = await ai.describe();
  const agent = catalog.agents.find((item) => item.key === chatSupportAgent);
  if (!agent) throw new ChatError(404, "chat_agent", "Chat agent was not found");
  return { catalog, agent };
}

async function saveChatSupportAgent(
  ai: Pick<AI, "describe" | "updateAgent">,
  patch: ChatAgentPatch,
) {
  const current = await readChatSupportAgent(ai);
  try {
    const catalog = await ai.updateAgent({
      key: current.agent.key,
      instructions: patch.instructions ?? current.agent.instructions,
      provider: patch.provider ?? current.agent.provider,
      modelId: patch.modelId ?? current.agent.modelId,
      tools: patch.tools ?? current.agent.tools,
      maxSteps: patch.maxSteps ?? current.agent.maxSteps,
      enabled: patch.enabled ?? current.agent.enabled,
      temperature: current.agent.temperature,
      maxOutputTokens: current.agent.maxOutputTokens,
    });
    const agent = catalog.agents.find((item) => item.key === chatSupportAgent);
    if (!agent) throw new ChatError(404, "chat_agent", "Chat agent was not found");
    return { catalog, agent };
  } catch (error) {
    if (error instanceof ChatError) throw error;
    if (error instanceof AIError) throw new ChatError(400, "chat_settings", error.message);
    throw error;
  }
}

export async function previewParts(database: Database, siteId: string, parts: readonly { id: string }[], publicStorageBase?: string) {
  const shown: ChatTranscriptMessage[] = [];
  const turnId = crypto.randomUUID();
  let seq = 0;
  for (const part of parts) {
    const loaded = await loadStoredMessage(database, siteId, part.id);
    if (!loaded) continue;
    const card = await presentCard(database, siteId, loaded.id, loaded.type, loaded.content, publicStorageBase);
    if (!card) continue;
    if (card.type !== "text" && JSON.stringify(card).length > chatStoredJsonLimit) continue;
    seq += 1;
    const now = new Date().toISOString();
    if (card.type === "text") {
      shown.push({ id: "", turnId, seq, role: "assistant", kind: "text", text: card.text, createdAt: now });
      continue;
    }
    shown.push({ id: "", turnId, seq, role: "assistant", kind: "card", text: "", card, createdAt: now });
  }
  return shown;
}

async function writeParts(
  database: Database,
  input: Readonly<{
    siteId: string;
    conversationId: string;
    turnId: string;
    role: "user" | "assistant";
    parts: readonly ChatConfiguredPart[];
    seq: number;
    publicStorageBase?: string;
  }>,
) {
  const written: ChatTranscriptMessage[] = [];
  let seq = input.seq;
  for (const part of input.parts) {
    const loaded = await loadStoredMessage(database, input.siteId, part.id);
    if (!loaded) continue;
    const card = await presentCard(database, input.siteId, loaded.id, loaded.type, loaded.content, input.publicStorageBase);
    if (!card) continue;
    seq += 1;
    const now = new Date().toISOString();
    const id = crypto.randomUUID();
    if (card.type === "text") {
      await insertMessage(database, {
        id,
        siteId: input.siteId,
        conversationId: input.conversationId,
        turnId: input.turnId,
        seq,
        role: input.role,
        kind: "text",
        content: card.text,
        cardJson: "",
        createdAt: now,
      });
      written.push({ id, turnId: input.turnId, seq, role: input.role, kind: "text", text: card.text, createdAt: now });
      continue;
    }
    const cardJson = JSON.stringify(card);
    if (cardJson.length > chatStoredJsonLimit) continue;
    await insertMessage(database, {
      id,
      siteId: input.siteId,
      conversationId: input.conversationId,
      turnId: input.turnId,
      seq,
      role: input.role,
      kind: "card",
      content: card.id,
      cardJson,
      createdAt: now,
    });
    written.push({ id, turnId: input.turnId, seq, role: input.role, kind: "card", text: "", card, createdAt: now });
  }
  return written;
}

async function openOccurrence(database: Database, conversationId: string, libraryId: string, recordId?: string) {
  const db = orm(database);
  const row = recordId
    ? await db
      .table("chat_messages")
      .select("id", "seq", "turn_id", "card_json")
      .where("id", recordId)
      .where("conversation_id", conversationId)
      .where("kind", "card")
      .where("content", libraryId)
      .first<{ id: string; seq: number; turn_id: string; card_json: string }>()
    : await db
      .table("chat_messages")
      .select("id", "seq", "turn_id", "card_json")
      .where("conversation_id", conversationId)
      .where("kind", "card")
      .where("content", libraryId)
      .orderBy("seq", "desc")
      .limit(1)
      .first<{ id: string; seq: number; turn_id: string; card_json: string }>();
  if (recordId && !row) throw new ChatError(404, "chat_message", "Message was not found");
  if (!row) {
    const db = orm(database);
    const existing = await db
      .table("chat_submissions")
      .select("record_id")
      .where("conversation_id", conversationId)
      .where("message_id", libraryId)
      .first<{ record_id: string }>();
    if (existing) throw new ChatError(409, "chat_submission", "This message is already closed");
    return { recordId: crypto.randomUUID(), seq: null, turnId: "", card: undefined as ChatPublicMessage | undefined };
  }
  const taken = await db.table("chat_submissions").select("id").where("record_id", row.id).first();
  if (taken) throw new ChatError(409, "chat_submission", "This message is already closed");
  const later = await db
    .table("chat_messages")
    .select("id")
    .where("conversation_id", conversationId)
    .where("seq", ">", row.seq)
    .where("turn_id", "<>", row.turn_id)
    .first();
  if (later) throw new ChatError(409, "chat_submission", "This message is already closed");
  const card = parseCard(row.card_json);
  return { recordId: row.id, seq: row.seq, turnId: row.turn_id, card: card && card.id === libraryId ? card : undefined };
}

async function recordSubmission(
  database: Database,
  input: Readonly<{
    conversationId: string;
    recordId: string;
    messageId: string;
    seq: number | null;
    turnId: string;
    kind: "choice" | "form";
    payload: string;
    path?: string;
    locale?: string;
    createdAt: string;
  }>,
) {
  const id = crypto.randomUUID();
  try {
    const db = orm(database);
    const written = await db
      .table("chat_submissions")
      .insertUsing(
        ["id", "conversation_id", "record_id", "message_id", "kind", "payload_json", "created_at", "page_path", "locale"],
        "select ?, ?, ?, ?, ?, ?, ?, ?, ?\n       where not exists (\n         select 1 from chat_submissions where record_id = ?\n       )\n       and (\n         ? is null\n         or not exists (\n           select 1 from chat_messages as later\n           where later.conversation_id = ? and later.seq > ? and later.turn_id != ?\n         )\n       )",
        id,
        input.conversationId,
        input.recordId,
        input.messageId,
        input.kind,
        input.payload,
        input.createdAt,
        input.path ? chatPath(input.path) : null,
        input.locale ? chatLocale(input.locale) : null,
        input.recordId,
        input.seq,
        input.conversationId,
        input.seq,
        input.turnId,
      )
      .run();
    if (!Number(written.rowsWritten)) throw new ChatError(409, "chat_submission", "This message is already closed");
    return id;
  } catch (error) {
    if (error instanceof ChatError) throw error;
    if (isDatabaseConstraintError(error, "unique", "chat_submissions")) {
      throw new ChatError(409, "chat_submission", "This message is already closed");
    }
    throw error;
  }
}

async function acceptSubmission(
  database: Database,
  conversationId: string,
  loaded: { id: string; content: ChatMessageContent },
  value: unknown,
  shownCard?: ChatPublicMessage,
) {
  if (shownCard) {
    const content = shownContent(loaded.content, shownCard);
    return content ? validateSubmission(content, value) : undefined;
  }
  const shown = await shownCards(database, conversationId, loaded.id);
  for (const card of shown) {
    const content = shownContent(loaded.content, card);
    const payload = content ? validateSubmission(content, value) : undefined;
    if (payload) return payload;
  }
  return validateSubmission(loaded.content, value);
}

function shownContent(library: ChatMessageContent, card: ChatPublicMessage): ChatMessageContent | undefined {
  if (library.type === "choice" && card.type === "choice") return { ...library, text: card.text, options: card.options };
  if (library.type === "form" && card.type === "form") {
    return { ...library, text: card.text, ...(card.submit ? { submit: card.submit } : {}), fields: card.fields };
  }
  return undefined;
}

async function shownCards(database: Database, conversationId: string, libraryId: string) {
  const db = orm(database);
  const rows = await db
    .table("chat_messages")
    .select("card_json")
    .where("conversation_id", conversationId)
    .where("kind", "card")
    .where("content", libraryId)
    .orderBy("seq", "desc")
    .getResult<{ card_json: string }>();
  return rows.results.flatMap((row) => {
    const card = parseCard(row.card_json);
    return card && card.id === libraryId ? [card] : [];
  });
}

async function backupAnswer(
  database: Database,
  recordId: string,
  libraryId: string,
  apply: (card: ChatPublicMessage) => ChatPublicMessage,
) {
  const db = orm(database);
  const rows = await db
    .table("chat_messages")
    .select("id", "card_json")
    .where("id", recordId)
    .where("kind", "card")
    .where("content", libraryId)
    .getResult<{ id: string; card_json: string }>();
  for (const row of rows.results) {
    const card = parseCard(row.card_json);
    if (!card || card.id !== libraryId) continue;
    const applied = apply(card);
    if (!answerVisible(applied)) continue;
    const next = JSON.stringify(applied);
    if (next.length > chatStoredJsonLimit || next === row.card_json) continue;
    const db = orm(database);
    await db.table("chat_messages").where("id", row.id).update({ card_json: next }).run();
  }
}

async function readTranscript(database: Database, _siteId: string | undefined, conversationId: string, publicStorageBase?: string) {
  const db = orm(database);
  const [rows, submissions] = await Promise.all([
    messageRows(database, conversationId),
    db
      .table("chat_submissions")
      .select("record_id", "kind", "payload_json")
      .where("conversation_id", conversationId)
      .orderBy("created_at")
      .getResult<{ record_id: string; kind: string; payload_json: string }>(),
  ]);
  const byRecord = new Map<string, ChatSubmissionPayload>();
  for (const row of submissions.results) {
    const payload = submissionPayload(row.kind, row.payload_json);
    if (payload) byRecord.set(row.record_id, payload);
  }
  return rows.map((row) => toMessage(row, byRecord.get(row.id), publicStorageBase));
}

async function messageRows(database: Database, conversationId: string) {
  const db = orm(database);
  const rows = await db
    .table("chat_messages")
    .select("id", "turn_id", "seq", "role", "kind", "content", "card_json", "created_at")
    .where("conversation_id", conversationId)
    .orderBy("seq")
    .getResult<MessageRow>();
  return rows.results;
}

function toMessage(row: MessageRow, submission?: ChatSubmissionPayload, publicStorageBase?: string): ChatTranscriptMessage {
  if (row.kind === "text") {
    return {
      id: row.id,
      turnId: row.turn_id,
      seq: row.seq,
      role: row.role,
      kind: "text",
      text: row.content,
      createdAt: row.created_at,
    };
  }
  const stored = parseCard(row.card_json);
  const card = stored ? rewriteStoredCard(stored, publicStorageBase) : undefined;
  const annotated = card ? visibleAnswer(card, submission) : undefined;
  return {
    id: row.id,
    turnId: row.turn_id,
    seq: row.seq,
    role: row.role,
    kind: "card",
    text: "",
    ...(annotated ? { card: annotated } : {}),
    createdAt: row.created_at,
  };
}

function visibleAnswer(card: ChatPublicMessage, submission?: ChatSubmissionPayload): ChatPublicMessage {
  if (card.type === "choice") {
    const fromSubmission = submission?.kind === "choice";
    if (card.selection === "multiple") {
      const labels = fromSubmission && "labels" in submission
        ? submission.labels
        : Array.isArray(card.selected) ? card.selected : undefined;
      if (labels && labels.every((label) => card.options.some((option) => option.label === label))) {
        if (!labels.length) {
          const { selected: _selected, ...rest } = card;
          return rest;
        }
        return { ...card, selected: labels };
      }
      if (!fromSubmission && !Array.isArray(card.selected)) return card;
      const { selected: _selected, ...rest } = card;
      return fromSubmission ? { ...rest, closed: true } : rest;
    }
    const value = fromSubmission && "value" in submission ? submission.value : typeof card.selected === "string" ? card.selected : undefined;
    if (typeof value === "string" && card.options.some((option) => option.label === value)) return { ...card, selected: value };
    if (!fromSubmission && typeof card.selected !== "string") return card;
    const { selected: _selected, ...rest } = card;
    return fromSubmission ? { ...rest, closed: true } : rest;
  }
  if (card.type === "form") {
    const fromSubmission = submission?.kind === "form";
    const value = fromSubmission ? submission.fields : card.answers;
    if (value && value.every((answer) => card.fields.some((field) => field.label === answer.label))) {
      return { ...card, submitted: true, answers: value };
    }
    if (!fromSubmission && card.submitted === undefined && card.answers === undefined) return card;
    const { submitted: _submitted, answers: _answers, ...rest } = card;
    return fromSubmission ? { ...rest, closed: true } : rest;
  }
  return card;
}

function answerVisible(card: ChatPublicMessage) {
  if (card.type === "choice") {
    if (Array.isArray(card.selected)) return card.selected.every((label) => card.options.some((option) => option.label === label));
    return card.selected === undefined || card.options.some((option) => option.label === card.selected);
  }
  if (card.type === "form") {
    if (!card.answers) return card.submitted === undefined;
    return card.answers.every((answer) => card.fields.some((field) => field.label === answer.label));
  }
  return true;
}

async function modelMessages(database: Database, siteId: string, conversationId: string, rows: readonly MessageRow[]): Promise<AITextMessage[]> {
  const db = orm(database);
  const submissions = await db
    .table("chat_submissions")
    .select("kind", "payload_json", "created_at")
    .where("conversation_id", conversationId)
    .orderBy("created_at")
    .getResult<{ kind: string; payload_json: string; created_at: string }>();
  const pieces: { at: string; tie: number; role: "user" | "assistant"; content: string }[] = [];
  for (const row of rows) {
    const content = row.kind === "card" ? await replayMarker(database, siteId, row.card_json) : row.content;
    if (!content) continue;
    pieces.push({ at: row.created_at, tie: 1, role: row.role, content });
  }
  for (const row of submissions.results) {
    const payload = submissionPayload(row.kind, row.payload_json);
    const content = payload ? answerForModel(payload) : "";
    if (!content) continue;
    pieces.push({ at: row.created_at, tie: 0, role: "user", content });
  }
  pieces.sort((left, right) => left.at < right.at ? -1 : left.at > right.at ? 1 : left.tie - right.tie);
  const messages: { role: "user" | "assistant"; content: string }[] = [];
  for (const piece of pieces) {
    const last = messages.at(-1);
    if (last && last.role === piece.role) last.content = `${last.content}\n${piece.content}`;
    else messages.push({ role: piece.role, content: piece.content });
  }
  return messages.slice(-80);
}

async function loadCard(database: Database, siteId: string, id: string, publicStorageBase?: string) {
  const loaded = await loadStoredMessage(database, siteId, id);
  if (!loaded) return undefined;
  return presentCard(database, siteId, loaded.id, loaded.type, loaded.content, publicStorageBase);
}

function rewriteStoredCard(card: ChatPublicMessage, publicStorageBase?: string): ChatPublicMessage {
  if (!publicStorageBase) return card;
  return rewriteCardValue(card, publicStorageBase);
}

function rewriteCardValue(value: ChatPublicMessage, base: string): ChatPublicMessage {
  const next: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) next[key] = rewriteCardField(item, base);
  return next as ChatPublicMessage;
}

function rewriteCardField(value: unknown, base: string): unknown {
  if (typeof value === "string") return rewriteStoredStorageUrl(value, base);
  if (Array.isArray(value)) return value.map((item) => rewriteCardField(item, base));
  if (value && typeof value === "object") {
    const next: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) next[key] = rewriteCardField(item, base);
    return next;
  }
  return value;
}

async function loadStoredMessage(database: Database, _siteId: string, id: string) {
  if (!isMessageId(id)) return undefined;
  const db = orm(database);
  const row = await db
    .table("chat_library")
    .select("id", "message_type", "content_json")
    .where("id", id)
    .first<{ id: string; message_type: string; content_json: string }>();
  if (!row || !isChatMessageType(row.message_type)) return undefined;
  const content = normalizeCardContent(row.message_type, parseJson(row.content_json));
  if (!content) return undefined;
  return { id: row.id, type: row.message_type as ChatMessageType, content: content as ChatMessageContent };
}

async function requireConversation(database: Database, siteId: string, ticket: string) {
  const conversation = await findConversation(database, siteId, ticket);
  if (!conversation) throw new ChatError(401, "chat_ticket", "Chat ticket is not valid");
  return conversation;
}

async function findConversation(database: Database, _siteId: string, ticket: string) {
  const hash = await sha256Hex(ticket);
  const db = orm(database);
  const row = await db
    .table("chat_conversations")
    .select("id", "locale", "page_path")
    .where("token_hash", hash)
    .first<ConversationRow>();
  return row ?? undefined;
}

async function nextSeq(database: Database, conversationId: string) {
  const db = orm(database);
  const row = await db
    .table("chat_messages")
    .project({
      expression: expr.coalesce(expr.aggregate("max", expr.col("seq")), expr.number(0)),
      as: "seq",
    })
    .where(expr.eq(expr.col("conversation_id"), conversationId))
    .first<{ seq: number }>();
  return Number(row?.seq ?? 0) + 1;
}

async function insertMessage(
  database: Database,
  input: Readonly<{
    id?: string;
    siteId: string;
    conversationId: string;
    turnId: string;
    seq: number;
    role: "user" | "assistant";
    kind: "text" | "card";
    content: string;
    cardJson: string;
    createdAt?: string;
  }>,
) {
  const createdAt = input.createdAt ?? new Date().toISOString();
  const db = orm(database);
  await db
    .table("chat_messages")
    .insert({
      id: input.id ?? crypto.randomUUID(),
      conversation_id: input.conversationId,
      turn_id: input.turnId,
      seq: input.seq,
      role: input.role,
      kind: input.kind,
      content: input.content,
      card_json: input.cardJson,
      created_at: createdAt,
    })
    .run();
}

async function touch(database: Database, conversationId: string) {
  const db = orm(database);
  await db
    .table("chat_conversations")
    .where("id", conversationId)
    .update({ updated_at: new Date().toISOString() })
    .run();
}

function userMessage(text: string, turnId: string, seq: number): ChatTranscriptMessage {
  return { id: "", turnId, seq, role: "user", kind: "text", text, createdAt: "" };
}

function collectReplyReferences(key: string, output: unknown, files: Map<string, string>, sources: Map<string, { href: string; title: string }>, allowed: Set<string>) {
  if (key === "cms.asset.get") {
    const file = downloadFromAsset(output);
    if (file) files.set(file.id, file.url);
  } else if (key === "cms.entry.search.public" || key === "cms.entry.query.public" || key === "chat.context.get") {
    const evidence = output as { items?: unknown[]; entry?: unknown } | null;
    const items = key === "chat.context.get" ? [evidence?.entry] : evidence?.items;
    for (const item of Array.isArray(items) ? items : []) {
      const record = item as { id?: unknown; source?: { href?: unknown; title?: unknown }; files?: unknown } | null;
      const href = record?.source?.href;
      const title = record?.source?.title;
      if (typeof record?.id === "string" && typeof href === "string" && typeof title === "string"
        && href.startsWith("/") && !href.startsWith("//") && !/[\\\u0000-\u001f\u007f]/u.test(href)) {
        sources.set(record.id, { href, title });
      }
      const links = record?.files;
      if (!Array.isArray(links)) continue;
      for (const file of links) {
        if (typeof file?.id === "string" && typeof file.url === "string") files.set(file.id, file.url);
      }
    }
  } else if (key === "chat.knowledge.query") {
    for (const id of messageIds(output)) allowed.add(id);
  }
}

function downloadFromAsset(value: unknown) {
  if (!value || typeof value !== "object") return;
  const asset = value as Record<string, unknown>;
  if (asset.assetType !== "file" || asset.extensionStatus !== "active" || typeof asset.extensionId !== "string") return;
  if (!asset.delivery || typeof asset.delivery !== "object") return;
  const delivery = asset.delivery as Record<string, unknown>;
  if (delivery.type === "file" && typeof delivery.url === "string" && delivery.url) {
    return { id: asset.extensionId, url: delivery.url };
  }
}

function messageIds(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return [];
  const messages = (value as { messages?: unknown }).messages;
  if (!Array.isArray(messages)) return [];
  const ids: string[] = [];
  for (const message of messages) {
    if (!message || typeof message !== "object") continue;
    const id = (message as { id?: unknown }).id;
    if (typeof id === "string" && isMessageId(id)) ids.push(id);
  }
  return ids;
}

function parseCard(value: string): ChatPublicMessage | undefined {
  try {
    const parsed = JSON.parse(value) as unknown;
    return isPublicMessage(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

export async function replayMarker(database: Database, siteId: string, cardJson: string) {
  const card = parseCard(cardJson);
  if (!card) return "";
  const loaded = await loadStoredMessage(database, siteId, card.id);
  if (loaded) return libraryMarker(loaded.id, loaded.content);
  return `[[${JSON.stringify(publicReplay(card))}]]`;
}

function publicReplay(card: ChatPublicMessage) {
  if (card.type === "text") return { id: card.id, type: card.type, text: card.text };
  if (card.type === "image") return { id: card.id, type: card.type, image: card.image, alt: card.alt, ...(card.url ? { url: card.url } : {}) };
  if (card.type === "file") return { id: card.id, type: card.type, image: card.image, alt: card.alt, source: card.source, label: card.label, assetType: card.assetType };
  if (card.type === "link") return { id: card.id, type: card.type, url: card.url, target: card.target, assetId: card.assetId, alt: card.alt, description: card.description };
  if (card.type === "rich") return { id: card.id, type: card.type, assetId: card.assetId, alt: card.alt, title: card.title, description: card.description, url: card.url, target: card.target };
  if (card.type === "social") return { id: card.id, type: card.type, kind: card.kind, assetId: card.assetId, alt: card.alt, title: card.title, description: card.description, reach: card.reach };
  if (card.type === "choice") {
    return {
      id: card.id,
      type: card.type,
      text: card.text,
      ...(card.prompt ? { prompt: card.prompt } : {}),
      ...(card.selection ? { selection: card.selection } : {}),
      ...(card.submit ? { submit: card.submit } : {}),
      options: card.options,
    };
  }
  return { id: card.id, type: card.type, text: card.text, ...(card.prompt ? { prompt: card.prompt } : {}), ...(card.submit ? { submit: card.submit } : {}), fields: card.fields };
}

function answerForModel(payload: ChatSubmissionPayload) {
  if (payload.kind === "choice") return "labels" in payload ? payload.labels.join(", ") : payload.label.trim() || payload.value;
  return payload.fields.map((field) => `${field.label}: ${field.value}`).join("\n");
}

function submissionPayload(kind: string, raw: string): ChatSubmissionPayload | undefined {
  const parsed = parseJson(raw);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
  const row = parsed as Record<string, unknown>;
  if (kind === "choice" && row.kind === "choice" && Array.isArray(row.labels)) {
    const labels = row.labels.flatMap((item) => typeof item === "string" ? [item] : []);
    if (labels.length === row.labels.length) return { kind: "choice", labels };
    return undefined;
  }
  if (kind === "choice" && row.kind === "choice" && typeof row.value === "string" && typeof row.label === "string") {
    return { kind: "choice", value: row.value, label: row.label };
  }
  if (kind === "form" && row.kind === "form" && Array.isArray(row.fields)) {
    const fields = row.fields.flatMap((field) => {
      if (!field || typeof field !== "object") return [];
      const item = field as Record<string, unknown>;
      if (typeof item.label !== "string" || typeof item.value !== "string") return [];
      return [{ label: item.label, value: item.value }];
    });
    if (fields.length !== row.fields.length || !fields.length) return undefined;
    return { kind: "form", fields };
  }
  return undefined;
}

type LibraryStoredRow = Readonly<{
  id: string;
  remark: string;
  prompt: string;
  keywords: string;
  kind: string;
  message_type: string;
  content_json: string;
  updated_at: string;
}>;

function presentLibraryRow(row: LibraryStoredRow) {
  const content = libraryContent(row.kind, row.message_type, parseJson(row.content_json));
  if (!content) return undefined;
  return {
    id: row.id,
    remark: row.remark,
    prompt: row.prompt,
    keywords: keywordList(row.keywords).join(" "),
    kind: row.kind,
    type: row.message_type,
    content,
    updatedAt: row.updated_at,
  };
}

function libraryContent(kind: string, type: string, value: unknown) {
  if (kind === "message") return isChatMessageType(type) ? normalizeCardContent(type, value) : undefined;
  if (kind !== "knowledge") return undefined;
  return normalizeKnowledgeContent(type, value);
}

function encodedLibraryContent(kind: string, type: string, value: unknown) {
  const content = kind === "knowledge" ? normalizeKnowledgeContent(type, value) : isChatMessageType(type) ? normalizeCardContent(type, value) : undefined;
  if (!content) throw new ChatError(400, "chat_message", "Message is invalid");
  const encoded = JSON.stringify(content);
  if (encoded.length > chatStoredJsonLimit) throw new ChatError(400, "chat_message", "Message is invalid");
  return encoded;
}

function libraryNote(value: string | undefined, limit: number) {
  const text = (value ?? "").trim();
  return text.length > limit ? undefined : text;
}

function parseJson(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return {};
  }
}

function createToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

async function sha256Hex(value: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export { queryTokens };
