import { orm } from "@platform/database/builder.ts";
import { expr } from "@platform/database/expression.ts";
import { s } from "@platform/schema/index.ts";
import type { AIApp } from "../../common/ai/contracts.ts";
import { defineAITool } from "../../common/ai/contracts.ts";
import { defineAIModule } from "../../common/ai/service.ts";
import type { TelemetryEngine } from "@platform/telemetry/engine.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { Config } from "../../common/config/contracts.ts";
import { readPublicEntryEvidence, readPublicPageIdentity } from "../cms/service.ts";
import { recordChatActivity, searchActivityInputs } from "./activity.ts";
import { chatMessageTypes, type ChatMessageType } from "./cards.ts";
import { queryKnowledge } from "./knowledge.ts";

export const chatAIToolKeys = ["chat.knowledge.query", "chat.context.get"] as const;

/** Shown only in the model view of the user message sent after the visitor changes page. */
export const chatPlaceChangedNote = "The visitor moved to a different page. Call chat_context_get before assuming which page they are viewing.";

/** How to read the chat tools. Appended when a reply runs, after the agent instructions. */
export function chatToolInstructions(sourceLocale?: string, publicModules: readonly { key: string; name: string }[] = []) {
  return [
    "Use the workflow and citation format below. Use site guidance for content scope, terminology, and business rules.",
    sourceLocale ? `The site's source content locale is ${sourceLocale}.` : "",
    "Use the site source language for topic keywords, alternate names, focus phrases, and other content search text across tools. Keep exact identifiers, links, and document-language requirements intact. For a keyword query with cms_entry_query_public, omit locale so the source index is used. For chat.knowledge.query, prefer distinctive source-language tags as separate keywords.",
    publicModules.length ? `Active public CMS modules (key and display name): ${JSON.stringify(publicModules)}` : "",
    "Choose the module by the resource requested and carry forward the subject from prior turns. Use product for a product detail link, product-cate for a product category, article for an article, or catalog for a catalog when those keys are available. A product request after an article still uses product. When the visitor requests different resources, search their modules in parallel in the same tool step. When one search is empty, finish the remaining requested work and say which resource is missing. Omit moduleKey for a site-wide search without a requested content type.",
    "For a site content question, call cms_entry_search_public directly. Put the source-language name or distinguishing feature first. For a single subject or link, set primaryTopicOnly true and use genuine alternate names for the same subject as extra terms. Keep identifiers as written and use the terminology from site guidance. Preserve the distinguishing feature when translating search terms. For uses, specifications or procedures, include short source-language focus phrases (for example, \"used for\", \"suitable for\", \"applications\"). Keep question words in the focus phrases unless they are part of an entry title.",
    "When the evidence answers the entire request, reply in the visitor's language. A topic match or related document does not verify a specific claim. If essential evidence is missing, continue the relevant lookup or use the configured handoff workflow. For an applications question, use the explicit list whose lead-in names the requested type. Translate each item faithfully. If the visitor asks only for applications and a source, end after the list and citation.",
    "Cite each CMS page once using [[{\"sourceId\":\"the returned entry id\",\"label\":\"source title or translated title\"}]] when the entry has source.href. The marker renders the clickable source link. Omit raw URLs and Markdown links for CMS page citations, including any separate URL line.",
    "For link-only requests, give the verified links with their titles. Identify an optional product feature or a related product accurately when it explains the match.",
    "For downloads, start with cms_entry_search_public with includeFiles true and scope it to the requested document type when the module is known. Search the title or subject, preserving edition and language as selection criteria. Offer up to two relevant files unless the visitor asks for more. For a returned verified file, emit [[{\"fileId\":\"the returned file id\",\"label\":\"file or entry title\"}]]. If no file qualifies, offer the entry page when available and identify it as a page.",
    "For a question about the current page itself, call chat_context_get with the distinguishing source-language keyword. For uses, specifications or procedures, also pass the same focus phrases you would use for site search. Set includeFiles when the visitor wants a download from this page. Use the current entry only as a subject clue when the visitor requests a different resource.",
    "Use cms_entry_query_public with requireActive true for browsing, structured filters, an exact entry, or when the site search tool is unavailable. For public query and schema tools, pass the known moduleKey or moduleId. Use cms_module_list_public when the relevant module is unknown. Discover a custom filter with cms_entry_schema_public only if needed. If only a file reference is available and cms_asset_get is enabled, resolve it first and use its returned extensionId in the file marker. Report tool failures separately from empty results.",
    "Answer the immediate request first and carry forward the topic, quantity, intended use and constraints already given. When the visitor asks for help choosing, compare relevant options against their stated needs using public content. Ask one question only if it would change the choice.",
    "For a quote request, start with chat_knowledge_query({\"cardType\":\"form\"}). Read the returned form titles, guidance and fields. If a suitable form exists, present it immediately and stop searching. A quote request alone does not require product recommendations. Search for products when the visitor also asks for selection or a specific item must be identified to proceed. If no suitable form exists, use another relevant configured contact channel.",
    "When presenting a form, acknowledge the known requirements and explain the next action using the form’s actual fields. Translate the configured labels, placeholders and choices faithfully. Keep previously stated requirements in the reply; do not ask the visitor to re-enter them in an unrelated form field. Avoid asking in chat for values the form collects, or describing an extra field as required without site evidence. Confirm a submission or quote only after it actually occurs.",
    "Use chat_knowledge_query for support guidance, corpus references, and message cards. Its keywords match library tags; it does not search CMS entries. Use returned corpus material as background and show cards only with the supplied IDs. Answer greetings directly.",
  ].filter(Boolean).join("\n");
}

export const chatAITools = defineAIModule("chat", chatAIToolKeys, async () => ({
  tools: [chatKnowledgeQueryTool, chatContextGetTool],
}));

const chatContextGetTool = defineAITool({
  key: "chat.context.get",
  description: "Read the visitor’s current public page entry. Supply a short source-language keyword naming the subject. For uses, specifications or procedures, also supply short focus phrases such as applications or suitable for. Set includeFiles for a download from this page. If the page has no public entry, search by topic using cms_entry_search_public.",
  input: s.object({
    keyword: s.string().trim().min(1).max(100).optional(),
    focus: s.array(s.string().trim().min(1).max(80)).min(1).max(4).optional(),
    includeFiles: s.boolean().optional(),
  }),
  create(app) {
    const host = chatHost(app);
    return async (input, context) => {
      const database = await host.database();
      const previewPath = contextText(context.context, "previewPath");
      const place = previewPath ? {
        path: previewPath,
        locale: contextText(context.context, "locale"),
        moduleId: null,
        entryId: null,
        pageId: null,
        ...await readPublicPageIdentity(database, previewPath),
      } : await readChatContext(database, contextText(context.context, "conversationId"));
      const { moduleId, entryId } = place;
      if (!moduleId || !entryId) return { ...place, entry: null };
      const { keyword, focus, includeFiles } = input as { keyword?: string; focus?: readonly string[]; includeFiles?: boolean };
      const entry = await readPublicEntryEvidence({
        database,
        config: await host.config(),
        publicStorageBase: host.publicStorageBase,
      }, { moduleId, entryId, keyword, focus, includeFiles });
      return { ...place, entry };
    };
  },
});

export async function readChatContext(database: Database, conversationId: string) {
  const empty = { path: "", locale: "", moduleId: null, entryId: null, pageId: null };
  if (!conversationId) return empty;
  const db = orm(database);
  const row = await db
    .table("chat_conversations")
    .select("locale", "page_path", "module_id", "entry_id", "page_id")
    .where("id", conversationId)
    .first<{
      locale: string;
      page_path: string;
      module_id: string | null;
      entry_id: string | null;
      page_id: string | null;
    }>();
  if (!row) return empty;
  return {
    path: row.page_path,
    locale: row.locale,
    moduleId: row.module_id,
    entryId: row.entry_id,
    pageId: row.page_id,
  };
}

const chatKnowledgeQueryTool = defineAITool({
  key: "chat.knowledge.query",
  description: "Find support guidance and message cards by matching library keyword tags. Supply short topic terms in the site content language, or browse messages by cardType when the tags are unknown. Use page to browse more cards of that type. A first-page search by type and tags returns type-only candidates if the tags miss (matchedBy: cardTypeOnly). Check their purpose. An empty tag search can list availableCardTypes for a typed lookup. Use knowledge[].content as reference material. Render a relevant messages item as [[ followed by its JSON and ]] on its own line. Localize visitor-facing wording while preserving the returned id, links, choices and structure. Use prompt and guide internally, including on a submitted choice or form. For content entries use cms_entry_search_public.",
  input: s.object({
    keywords: s.array(s.string().trim().min(1).max(40)).max(8).optional(),
    cardType: s.enum(chatMessageTypes).optional(),
    page: s.integer().min(1).max(10000).optional(),
  }),
  create(app) {
    const host = chatHost(app);
    return async (input, context) => {
      const siteId = contextText(context.context, "siteId");
      if (!siteId) return { messages: [], knowledge: [] };
      const { keywords = [], cardType, page } = input as { keywords?: string[]; cardType?: ChatMessageType; page?: number };
      if (!keywords.length && !cardType) throw new Error("Supply keywords or cardType");
      const database = await host.database();
      const found = await queryKnowledge(database, siteId, keywords, cardType, page);
      const locale = contextText(context.context, "locale");
      if (context.context?.preview !== true) {
        await recordChatActivity(host, searchActivityInputs(keywords, found).map((point) => ({
          ...point,
          ...(locale ? { locale } : {}),
        })));
      }
      if (found.messages.length || !keywords.length || (page ?? 1) !== 1) return found;
      if (cardType) {
        const candidates = await queryKnowledge(database, siteId, [], cardType);
        return { ...candidates, matchedBy: "cardTypeOnly" };
      }
      const db = orm(database);
      const types = await db
        .table("chat_library")
        .distinct()
        .project(expr.col("message_type"))
        .where(expr.eq(expr.col("kind"), "message"))
        .orderBy("message_type")
        .getResult<{ message_type: string }>();
      return { ...found, availableCardTypes: types.results.map(row => row.message_type) };
    };
  },
});

function chatHost(app: AIApp) {
  const host = app as {
    database?: () => Promise<Database>;
    config?: () => Promise<Config>;
    configuration?: Readonly<{ publicStorageBase?: string }>;
    telemetry?: () => Promise<TelemetryEngine>;
  };
  if (typeof host.database !== "function") throw new Error("Chat tools require database()");
  return {
    database: () => host.database!(),
    config: () => {
      if (typeof host.config !== "function") throw new Error("Chat page context requires config()");
      return host.config();
    },
    publicStorageBase: host.configuration?.publicStorageBase,
    telemetry: () => {
      if (typeof host.telemetry !== "function") return Promise.reject(new Error("Chat tools have no telemetry()"));
      return host.telemetry();
    },
  };
}

function contextText(context: unknown, key: string) {
  if (!context || typeof context !== "object" || Array.isArray(context)) return "";
  const value = (context as Record<string, unknown>)[key];
  return typeof value === "string" ? value : "";
}
