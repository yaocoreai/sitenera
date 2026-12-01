import { fromExpression } from "@platform/database/clauses.ts";
import { orm } from "@platform/database/builder.ts";
import type { Config } from "../../common/config/contracts.ts";
import { smtpAddress } from "../../common/email/service.ts";
import type { JsonValue } from "@platform/schema/index.ts";
import type { Database, DatabaseStatement } from "@platform/capability/contracts.ts";
import { cmsConfigFrom, readSiteRecord } from "../cms/service.ts";
import { isChatMessageType, isMessageId, normalizeCardContent, type ChatMessageContent } from "./cards.ts";
import { ChatError } from "./errors.ts";
import { normalizeKeywords } from "./knowledge.ts";

/** Code default tools for the chat.support agent. */
export const chatAgentTools = [
  "chat.knowledge.query",
  "chat.context.get",
  "cms.entry.search.public",
  "cms.module.list.public",
  "cms.entry.schema.public",
  "cms.entry.query.public",
  "common.net.request",
  "common.clock.now",
] as const;

export type ChatConfiguredPart = { readonly id: string };

export type ChatWindowOption = Readonly<{
  id: string;
  title: string;
  reply: readonly ChatConfiguredPart[];
}>;

type ChatFormEmailTemplate = Readonly<{ subject: string; text: string; html?: string }>;
export type ChatFormEmail = Readonly<{ enabled: boolean; recipient: string; template?: ChatFormEmailTemplate }>;

const defaultFormEmail: ChatFormEmail = { enabled: false, recipient: "" };
const formEmailAddress = smtpAddress();

export type ChatSiteConfig = Readonly<{
  greetings: readonly ChatConfiguredPart[];
  options: readonly ChatWindowOption[];
  formEmail: ChatFormEmail;
  /** Library rows whose prompts are added to the agent instructions when a reply runs. */
  context: readonly ChatConfiguredPart[];
}>;

export function chatSiteKey(_siteId?: string) {
  return "chat.site";
}

export async function readChatSite(config: Pick<Config, "get">, siteId?: string): Promise<ChatSiteConfig> {
  return (await readChatSiteSnapshot(config, siteId)).settings;
}

export async function readChatSiteSnapshot(config: Pick<Config, "get">, siteId?: string) {
  const stored = await config.get(chatSiteKey(siteId));
  const settings = normalizeChatSite(stored?.value, true) ?? { greetings: [], options: [], context: [], formEmail: defaultFormEmail };
  return { settings, version: stored?.version ?? 0 };
}

export async function writeChatSite(
  config: Pick<Config, "get" | "set">,
  siteId: string | undefined,
  value: unknown,
  expectedVersion?: number,
): Promise<ChatSiteConfig> {
  const settings = normalizeChatSite(value);
  if (!settings) throw new ChatError(400, "chat_settings", "Chat settings are invalid");
  const saved = await config.set(chatSiteKey(siteId), { value: settings as unknown as JsonValue, visibility: "private" }, "admin", expectedVersion);
  return normalizeChatSite(saved.value) ?? settings;
}

export async function assertChatSite(database: Database, _siteId?: string) {
  const site = await readSiteRecord(cmsConfigFrom(database));
  if (!site) throw new ChatError(404, "chat_site", "Site was not found");
}

export function removeChatSiteStatements(
  database: Database,
  _siteId?: string,
  condition?: Readonly<{ sql: string; bindings: readonly unknown[] }>,
): readonly DatabaseStatement[] {
  const predicate = condition ? ` where (${condition.sql})` : "";
  const bindings = [...(condition?.bindings ?? [])];
  const db = orm(database);
  return [
    db
      .table(fromExpression(`chat_submissions${predicate}`))
      .deleteFrom()
      .statement(...bindings),
    db
      .table(fromExpression(`chat_messages${predicate}`))
      .deleteFrom()
      .statement(...bindings),
    db
      .table(fromExpression(`chat_conversations${predicate}`))
      .deleteFrom()
      .statement(...bindings),
    db
      .table(fromExpression(`chat_library${predicate}`))
      .deleteFrom()
      .statement(...bindings),
  ];
}

export function normalizeChatSite(value: unknown, recoverFormEmail = false): ChatSiteConfig | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const row = value as Record<string, unknown>;
  const greetings = partsOf(row.greetings, 20);
  const options = optionsOf(row.options);
  const context = partsOf(row.context, 20);
  const formEmail = row.formEmail === undefined ? defaultFormEmail : formEmailOf(row.formEmail)
    ?? (recoverFormEmail ? defaultFormEmail : undefined);
  if (!greetings || !options || !context || !formEmail) return undefined;
  return { greetings, options, context, formEmail };
}

function formEmailOf(value: unknown): ChatFormEmail | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const { enabled, recipient, template } = value as Record<string, unknown>;
  if (typeof enabled !== "boolean" || typeof recipient !== "string") return undefined;
  const address = recipient.trim();
  if (address ? !formEmailAddress.safeParse(address).success : enabled) return undefined;
  if (template === undefined) return { enabled, recipient: address };
  if (!template || typeof template !== "object" || Array.isArray(template)) return undefined;
  const { subject, text, html } = template as Record<string, unknown>;
  if (typeof subject !== "string" || typeof text !== "string") return undefined;
  const title = subject.trim();
  const body = text.trim();
  if (!title || title.length > 200 || /[\r\n]/.test(title) || title.includes("{{fields}}")
    || body.length > 8_000 || !body.includes("{{fields}}")) return undefined;
  const markup = typeof html === "string" ? html.trim() : undefined;
  if (html !== undefined && (!markup || markup.length > 8_000 || !markup.includes("{{fields}}"))) return undefined;
  return { enabled, recipient: address, template: { subject: title, text: body, ...(markup ? { html: markup } : {}) } };
}

export function cardContentFrom(type: string, value: unknown): ChatMessageContent | undefined {
  if (!isChatMessageType(type)) return undefined;
  return normalizeCardContent(type, value);
}

function optionsOf(value: unknown): readonly ChatWindowOption[] | undefined {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 12) return undefined;
  const options: ChatWindowOption[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return undefined;
    const row = item as Record<string, unknown>;
    const rawId = typeof row.id === "string" ? row.id.trim() : "";
    if (rawId && !/^[A-Za-z0-9-]{1,36}$/.test(rawId)) continue;
    const title = textOf(row.title, 80);
    const reply = partsOf(row.reply, 12);
    if (!title || !reply?.length) continue;
    options.push({ id: rawId || crypto.randomUUID(), title, reply });
  }
  return options;
}

function partsOf(value: unknown, limit: number): readonly ChatConfiguredPart[] | undefined {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > limit) return undefined;
  const parts: ChatConfiguredPart[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return undefined;
    const row = item as Record<string, unknown>;
    if ("kind" in row || "code" in row) continue;
    if (typeof row.id !== "string" || !isMessageId(row.id)) continue;
    parts.push({ id: row.id });
  }
  return parts;
}

function textOf(value: unknown, limit: number) {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  if (!text || text.length > limit) return undefined;
  return text;
}

export function keywordsOrThrow(value: string) {
  const keywords = normalizeKeywords(value);
  if (!keywords) throw new ChatError(400, "chat_keywords", "Enter at least one keyword");
  return keywords;
}
