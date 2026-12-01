import type { TelemetryDataset, TelemetryPoint } from "@platform/telemetry/definition.ts";
import { defineTelemetryDataset, telemetryMaxPoints } from "@platform/telemetry/definition.ts";
import type { TelemetryEngine, TelemetryQueryResult } from "@platform/telemetry/engine.ts";
import type { TelemetryQuery } from "@platform/telemetry/query.ts";
import type { Database } from "@platform/capability/contracts.ts";
import { analyticsDayNumber, analyticsDayText, localDay, timestampLiteral } from "../analytics/service.ts";
import { programTimeZone } from "../../common/time/zone.ts";
import { cmsSiteOwnerId } from "../cms/service.ts";
import { isMessageId } from "./cards.ts";
import { queryTokens } from "./knowledge.ts";
import { chatLocale, chatPath } from "./transcript.ts";

export const chatActivityRetentionDays = 90;
export const chatActivityRankCap = 20;

export const chatActivityDataset: TelemetryDataset = defineTelemetryDataset({
  key: "chat-activity",
  version: 1,
  index: "siteId",
  strings: ["event", "path", "locale", "messageId", "messageType", "keyword", "searchId"],
  numbers: ["messageHits", "knowledgeHits", "day"],
});

const chatActivityEvents = ["open", "search", "card", "submission", "failure"] as const;
const chatActivityMessageTypes = ["text", "image", "file", "link", "rich", "social", "choice", "form"] as const;

export type ChatActivityEvent = (typeof chatActivityEvents)[number];

export type ChatActivityInput = Readonly<{
  event: ChatActivityEvent;
  path?: string;
  locale?: string;
  messageId?: string;
  messageType?: string;
  keyword?: string;
  searchId?: string;
  messageHits?: number;
  knowledgeHits?: number;
}>;

export type ChatActivitySource = Readonly<{
  database: () => Promise<Database>;
  telemetry: () => Promise<TelemetryEngine>;
}>;

export type ChatActivityTotals = Readonly<{
  opens: number;
  conversations: number;
  questions: number;
  cards: number;
  submissions: number;
  searches: number;
  emptySearches: number;
  failures: number;
}>;

export type ChatActivityCount = Readonly<{ key: string; count: number }>;

export type ChatShownCard = Readonly<{ kind: string; card?: { id?: string; type?: string } }>;

export function emptyChatActivityTotals(): ChatActivityTotals {
  return { opens: 0, conversations: 0, questions: 0, cards: 0, submissions: 0, searches: 0, emptySearches: 0, failures: 0 };
}

export function chatActivityTotalsAreEmpty(totals: ChatActivityTotals) {
  return totals.opens === 0
    && totals.conversations === 0
    && totals.questions === 0
    && totals.cards === 0
    && totals.submissions === 0
    && totals.searches === 0
    && totals.emptySearches === 0
    && totals.failures === 0;
}

/** Preview and resume count as an open. Creating the stored conversation does not. A resumed transcript is not counted again as cards. */
export function ticketActivityInputs(input: Readonly<{
  store: boolean;
  requestedTicket?: string;
  openedTicket: string;
  path?: string;
  locale?: string;
  messages: readonly ChatShownCard[];
}>): ChatActivityInput[] {
  if (input.store) return [];
  const resumed = Boolean(input.requestedTicket) && input.openedTicket === input.requestedTicket;
  const open: ChatActivityInput = { event: "open", path: input.path, locale: input.locale };
  return resumed ? [open] : [open, ...cardActivityInputs(input.messages)];
}

export function cardActivityInputs(messages: readonly ChatShownCard[]): ChatActivityInput[] {
  const points: ChatActivityInput[] = [];
  for (const message of messages) {
    if (message.kind !== "card" || !message.card?.id || !message.card.type) continue;
    points.push({ event: "card", messageId: message.card.id, messageType: message.card.type });
  }
  return points;
}

/** One point per keyword that was actually searched. They share a search id and the same hit counts. */
export function searchActivityInputs(
  keywords: readonly string[],
  found: Readonly<{ messages: readonly unknown[]; knowledge: readonly unknown[] }>,
): ChatActivityInput[] {
  const tokens = queryTokens(keywords);
  if (!tokens.length) return [];
  const searchId = crypto.randomUUID();
  return tokens.map((keyword) => ({
    event: "search" as const,
    keyword,
    searchId,
    messageHits: found.messages.length,
    knowledgeHits: found.knowledge.length,
  }));
}

export async function recordChatActivity(source: ChatActivitySource, inputs: readonly ChatActivityInput[], now = new Date()) {
  const drafted = inputs.flatMap((input) => {
    const point = draftActivityPoint(input);
    return point ? [point] : [];
  });
  if (!drafted.length) return;
  try {
    const database = await source.database();
    const zone = chatActivityTimeZone();
    const day = analyticsDayNumber(localDay(now, zone));
    const telemetry = await source.telemetry();
    const points: TelemetryPoint[] = drafted.map((point) => ({
      timestamp: now,
      index: cmsSiteOwnerId,
      strings: point.strings,
      numbers: { ...point.numbers, day },
    }));
    for (let index = 0; index < points.length; index += telemetryMaxPoints) {
      await telemetry.write(chatActivityDataset, points.slice(index, index + telemetryMaxPoints));
    }
  } catch {
    return;
  }
}

export async function queryChatActivity(
  telemetry: TelemetryEngine,
  input: Readonly<{
    start: Date;
    end: Date;
    select: TelemetryQuery["select"];
    extra?: TelemetryQuery["where"];
    groupBy?: readonly string[];
    groupByDay?: TelemetryQuery["groupByDay"];
    orderBy?: TelemetryQuery["orderBy"];
    limit?: number;
  }>,
): Promise<TelemetryQueryResult> {
  try {
    const result = await telemetry.query(chatActivityDataset, {
      select: input.select,
      where: [
        { field: "siteId", op: "eq", value: cmsSiteOwnerId },
        { field: "timestamp", op: "gte", value: timestampLiteral(input.start) },
        { field: "timestamp", op: "lt", value: timestampLiteral(input.end) },
        ...(input.extra ?? []),
      ],
      ...(input.groupBy ? { groupBy: input.groupBy } : {}),
      ...(input.groupByDay ? { groupByDay: input.groupByDay } : {}),
      ...(input.orderBy ? { orderBy: input.orderBy } : {}),
      ...(input.limit ? { limit: input.limit } : {}),
    });
    return {
      ...result,
      rows: result.rows.map((row) => {
        if (typeof row.day !== "number") return row;
        return { ...row, day: analyticsDayText(row.day) };
      }),
    };
  } catch (error) {
    return {
      rows: [],
      sampled: false,
      accuracy: "exact",
      unavailable: error instanceof Error ? error.message : "unavailable",
    };
  }
}

export function chatActivityTimeZone() {
  return programTimeZone;
}

export function chatActivityCount(value: unknown) {
  const number = typeof value === "number" ? value : Number(value ?? 0);
  if (!Number.isFinite(number) || number <= 0) return 0;
  return Math.trunc(number);
}

function draftActivityPoint(input: ChatActivityInput) {
  if (!(chatActivityEvents as readonly string[]).includes(input.event)) return undefined;
  const messageId = isMessageId(input.messageId ?? "") ? input.messageId!.toLowerCase() : "";
  const messageType = (chatActivityMessageTypes as readonly string[]).includes(input.messageType ?? "") ? input.messageType! : "";
  const keyword = queryTokens(input.keyword ? [input.keyword] : [])[0] ?? "";
  const searchId = isMessageId(input.searchId ?? "") ? input.searchId!.toLowerCase() : "";
  if ((input.event === "card" || input.event === "submission") && !messageId) return undefined;
  if (input.event === "search" && (!keyword || !searchId)) return undefined;
  const placed = input.event === "open" || input.event === "failure";
  return {
    strings: {
      event: input.event,
      path: input.path === undefined && !placed ? "" : chatPath(input.path),
      locale: input.locale === undefined && !placed ? "" : chatLocale(input.locale),
      messageId,
      messageType,
      keyword,
      searchId,
    },
    numbers: {
      messageHits: chatActivityCount(input.messageHits),
      knowledgeHits: chatActivityCount(input.knowledgeHits),
    },
  };
}
