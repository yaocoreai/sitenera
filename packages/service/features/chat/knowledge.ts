import { orm } from "@platform/database/builder.ts";
import type { Database } from "@platform/capability/contracts.ts";
import { isChatMessageType, normalizeCardContent, type ChatMessageType, type ChatMessageContent } from "./cards.ts";

export const chatLibraryKinds = ["knowledge", "message"] as const;
export type ChatLibraryKind = (typeof chatLibraryKinds)[number];
export const chatKnowledgeTypes = ["corpus"] as const;
export type ChatKnowledgeType = (typeof chatKnowledgeTypes)[number];

const keywordToken = /^[\p{L}\p{N}]{1,40}$/u;

function keywordTokens(value: string) {
  return value
    .split(/[^\p{L}\p{N}]+/u)
    .map((token) => token.toLowerCase())
    .filter((token) => keywordToken.test(token));
}

export function normalizeKeywords(value: string): string | undefined {
  const unique = [...new Set(keywordTokens(value))].slice(0, 16);
  if (!unique.length) return undefined;
  return `,${unique.join(",")},`;
}

export function keywordList(stored: string) {
  return stored.split(",").filter(Boolean);
}

export function queryTokens(values: readonly string[]) {
  return [...new Set(values.flatMap(keywordTokens))].slice(0, 8);
}

export async function queryKnowledge(
  database: Database, _siteId: string, keywords: readonly string[],
  cardType?: ChatMessageType, page = 1,
) {
  const tokens = queryTokens(keywords);
  if (!tokens.length && (!cardType || keywords.length)) return { messages: [], knowledge: [] };
  const conditions = ["kind = ?"];
  if (tokens.length) conditions.push(`(${tokens.map(() => "keywords like ?").join(" or ")})`);
  if (cardType) conditions.push("message_type = ?");
  const patterns = tokens.map((token) => `%,${token},%`);
  const listed = (kind: ChatLibraryKind) => orm(database)
    .table("chat_library")
    .selectRaw("id, prompt, message_type, content_json")
    .whereRaw(conditions.join(" and "))
    .orderByRaw("updated_at desc, id")
    .limitRaw("8")
    .offsetRaw("?")
    .statement(kind, ...patterns, ...(cardType ? [cardType] : []), (page - 1) * 8)
    .all<{ id: string; prompt: string; message_type: string; content_json: string }>();
  const [messageRows, knowledgeRows] = await Promise.all([listed("message"), cardType ? { results: [] } : listed("knowledge")]);
  const messages: ReturnType<typeof messageForModel>[] = [];
  for (const row of messageRows.results) {
    const parsed = parsedJson(row.content_json);
    if (!parsed || !isChatMessageType(row.message_type)) continue;
    const content = normalizeCardContent(row.message_type, parsed);
    if (!content) continue;
    messages.push(messageForModel(row.id, content, row.prompt));
  }
  const knowledge: ReturnType<typeof knowledgeForModel>[] = [];
  for (const row of knowledgeRows.results) {
    const parsed = parsedJson(row.content_json);
    if (!parsed) continue;
    const content = normalizeKnowledgeContent(row.message_type, parsed);
    if (!content) continue;
    knowledge.push(knowledgeForModel(row.id, row.message_type, row.prompt, content));
  }
  return { messages, knowledge };
}

function parsedJson(value: string) {
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return undefined;
  }
}

export function normalizeKnowledgeContent(type: string, value: unknown): string | undefined {
  if (type !== "corpus" || typeof value !== "string") return undefined;
  const text = value.trim();
  return text ? text : undefined;
}

function messageForModel(id: string, content: ChatMessageContent, prompt: string) {
  const { type, ...fields } = content;
  const cardPrompt = "prompt" in fields ? fields.prompt : undefined;
  const extra = !prompt ? {} : cardPrompt && cardPrompt !== prompt ? { guide: prompt } : cardPrompt ? {} : { prompt };
  return { id, type, ...fields, ...extra };
}

function knowledgeForModel(id: string, type: string, prompt: string, content: string) {
  return {
    id,
    type,
    content,
    ...(prompt ? { prompt } : {}),
  };
}
