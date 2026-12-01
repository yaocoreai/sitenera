import type { BaseAppContext } from "../app/context.ts";
import type { RequestContext } from "../route/controller.ts";
import {
  classifyBotSignal,
  isHeuristicBotUserAgent,
  type BotSignal,
  type RequestBot,
} from "./bot.ts";

export type ResolveBotOptions = Readonly<{
  trustProxy?: boolean;
}>;

export type BotService = Readonly<{
  resolve(reqCtx: RequestContext<any>, options?: ResolveBotOptions): RequestBot;
  classify(signal?: BotSignal): RequestBot;
}>;

const requestBotCache = new WeakMap<RequestContext<any>, RequestBot>();

export function createBot(app: Pick<BaseAppContext, "platform">): BotService {
  void app;
  return Object.freeze({
    resolve(reqCtx: RequestContext<any>, options?: ResolveBotOptions): RequestBot {
      return resolveRequestBot(reqCtx, options);
    },
    classify(signal?: BotSignal): RequestBot {
      return classifyBotSignal(signal);
    },
  });
}

export function resolveRequestBot(
  reqCtx: RequestContext<any>,
  options?: ResolveBotOptions,
): RequestBot {
  if (!reqCtx || typeof reqCtx !== "object") {
    throw new TypeError("Invalid request context for bot resolution");
  }
  if (options) {
    return classifyBotSignal(extractBotSignal(reqCtx, options));
  }
  const cached = requestBotCache.get(reqCtx);
  if (cached) return cached;
  const resolved = classifyBotSignal(extractBotSignal(reqCtx));
  requestBotCache.set(reqCtx, resolved);
  return resolved;
}

export const resolveBot = resolveRequestBot;

export function extractBotSignal(
  reqCtx: RequestContext<any>,
  options?: ResolveBotOptions,
): BotSignal | undefined {
  const cf = readRecord(reqCtx.cf);
  const cfBot = readRecord(cf?.botManagement);
  const userAgent = normalizeText(reqCtx.headers.get("user-agent"));

  if (cfBot) {
    const jsDetection = readRecord(cfBot.jsDetection);
    const botScore = normalizeScore(cfBot.score);
    const isVerifiedBot =
      typeof cfBot.verifiedBot === "boolean" ? cfBot.verifiedBot : undefined;
    const verifiedBotCategory = normalizeText(
      cfBot.verifiedBotCategory ?? cf?.verifiedBotCategory,
    );
    const staticResource =
      typeof cfBot.staticResource === "boolean" ? cfBot.staticResource : undefined;
    const corporateProxy =
      typeof cfBot.corporateProxy === "boolean" ? cfBot.corporateProxy : undefined;
    const jsDetectionPassed =
      typeof jsDetection?.passed === "boolean" ? jsDetection.passed : undefined;
    const detectionIds = normalizeDetectionIds(cfBot.detectionIds);
    const ja3Hash = normalizeText(cfBot.ja3Hash ?? cf?.ja3Hash);
    const ja4 = normalizeText(cfBot.ja4 ?? cf?.ja4);

    return Object.freeze({
      source: "cloudflare",
      ...(botScore !== undefined ? { botScore } : {}),
      ...(isVerifiedBot !== undefined ? { isVerifiedBot } : {}),
      ...(verifiedBotCategory ? { verifiedBotCategory } : {}),
      ...(staticResource !== undefined ? { staticResource } : {}),
      ...(corporateProxy !== undefined ? { corporateProxy } : {}),
      ...(jsDetectionPassed !== undefined ? { jsDetectionPassed } : {}),
      ...(detectionIds ? { detectionIds } : {}),
      ...(ja3Hash ? { ja3Hash } : {}),
      ...(ja4 ? { ja4 } : {}),
      ...(userAgent ? { userAgent } : {}),
    });
  }

  const trustsHeaders = (options?.trustProxy ?? reqCtx.app?.configuration?.trustProxy) === true;

  if (trustsHeaders) {
    const headerScore = normalizeScore(reqCtx.headers.get("cf-bot-score"));
    const headerVerified = normalizeBooleanHeader(
      reqCtx.headers.get("cf-verified-bot"),
    );
    const headerCategory = normalizeText(
      reqCtx.headers.get("cf-verified-bot-category"),
    );
    if (
      headerScore !== undefined ||
      headerVerified !== undefined ||
      headerCategory !== undefined
    ) {
      return Object.freeze({
        source: "cloudflare",
        ...(headerScore !== undefined ? { botScore: headerScore } : {}),
        ...(headerVerified !== undefined ? { isVerifiedBot: headerVerified } : {}),
        ...(headerCategory ? { verifiedBotCategory: headerCategory } : {}),
        ...(userAgent ? { userAgent } : {}),
      });
    }
  }

  if (userAgent) {
    const detected = isHeuristicBotUserAgent(userAgent);
    return Object.freeze({
      source: "heuristic",
      botScore: detected ? 1 : 99,
      isVerifiedBot: false,
      userAgent,
    });
  }

  return undefined;
}

function readRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function normalizeText(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function normalizeScore(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 99) {
    return value;
  }
  if (typeof value === "string" && /^\d{1,2}$/.test(value.trim())) {
    const parsed = Number(value.trim());
    return parsed >= 1 && parsed <= 99 ? parsed : undefined;
  }
  return undefined;
}

function normalizeBooleanHeader(value: string | null): boolean | undefined {
  if (!value) return undefined;
  const normalized = value.trim().toLowerCase();
  if (normalized === "true" || normalized === "1") return true;
  if (normalized === "false" || normalized === "0") return false;
  return undefined;
}

function normalizeDetectionIds(value: unknown): readonly number[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const ids = value.filter(
    (item): item is number => typeof item === "number" && Number.isSafeInteger(item),
  );
  return ids.length > 0 ? Object.freeze(ids) : undefined;
}
