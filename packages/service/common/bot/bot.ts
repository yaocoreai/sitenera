export type BotDetectionSource = "cloudflare" | "heuristic" | "none";
export type BotCapabilityLevel = "full" | "basic" | "none";

export type BotClassification =
  | "verified-bot"
  | "automated"
  | "likely-automated"
  | "likely-human"
  | "unknown";

export type BotScoreBand =
  | "not-computed"
  | "automated"
  | "likely-automated"
  | "likely-human";

export type BotSignal = Readonly<{
  source: BotDetectionSource;
  botScore?: number;
  isVerifiedBot?: boolean;
  verifiedBotCategory?: string;
  staticResource?: boolean;
  corporateProxy?: boolean;
  jsDetectionPassed?: boolean;
  detectionIds?: readonly number[];
  ja3Hash?: string;
  ja4?: string;
  userAgent?: string;
}>;

export type RequestBot = Readonly<{
  isBot: boolean;
  isVerifiedBot: boolean;
  source: BotDetectionSource;
  capabilityLevel: BotCapabilityLevel;
  classification: BotClassification;
  botScoreBand: BotScoreBand;
  botScore?: number;
  verifiedBotCategory?: string;
  staticResource?: boolean;
  corporateProxy?: boolean;
  jsDetectionPassed?: boolean;
  detectionIds?: readonly number[];
  ja3Hash?: string;
  ja4?: string;
  userAgent?: string;
}>;

const heuristicBotPattern =
  /\b(bot|crawler|spider|slurp|bingpreview|archiver|scraper|headlesschrome|phantomjs|playwright|puppeteer|selenium|webdriver|cypress|gptbot|chatgpt-user|oai-searchbot|claudebot|anthropic-ai|perplexitybot|bytespider|ccbot|google-extended|cohere-ai|meta-externalagent|facebookexternalhit|facebot|twitterbot|linkedinbot|slackbot|discordbot|telegrambot|whatsapp|pinterestbot|applebot|googlebot|bingbot|baiduspider|yandexbot|duckduckbot|petalbot|sogou|exabot|seznambot|curl|wget|python-requests|python-urllib|aiohttp|httpx|go-http-client|apache-httpclient|okhttp|axios|node-fetch|undici|postmanruntime|insomnia|scrapy|libwww-perl)\b/i;

export function isHeuristicBotUserAgent(userAgent: string): boolean {
  const normalized = userAgent.trim();
  if (!normalized) return false;
  return heuristicBotPattern.test(normalized);
}

export function computeBotScoreBand(score?: number): BotScoreBand {
  if (score === undefined || !Number.isInteger(score) || score <= 0 || score > 99) {
    return "not-computed";
  }
  if (score === 1) return "automated";
  if (score <= 29) return "likely-automated";
  return "likely-human";
}

export function classifyBotSignal(signal?: BotSignal): RequestBot {
  if (!signal || signal.source === "none") {
    return Object.freeze({
      isBot: false,
      isVerifiedBot: false,
      source: "none",
      capabilityLevel: "none",
      classification: "unknown",
      botScoreBand: "not-computed",
      ...(signal?.userAgent ? { userAgent: signal.userAgent } : {}),
    });
  }

  const capabilityLevel: BotCapabilityLevel =
    signal.source === "cloudflare" ? "full" : "basic";
  const normalizedScore =
    signal.botScore !== undefined &&
    Number.isInteger(signal.botScore) &&
    signal.botScore >= 1 &&
    signal.botScore <= 99
      ? signal.botScore
      : undefined;
  const band = computeBotScoreBand(normalizedScore);

  if (signal.isVerifiedBot === true) {
    return buildRequestBot({
      isBot: true,
      isVerifiedBot: true,
      source: signal.source,
      capabilityLevel,
      classification: "verified-bot",
      botScoreBand: band,
      botScore: normalizedScore,
      signal,
    });
  }

  if (signal.source === "heuristic") {
    const detectedByScore = normalizedScore !== undefined && normalizedScore <= 29;
    const detectedByUa =
      normalizedScore === undefined &&
      Boolean(signal.userAgent && isHeuristicBotUserAgent(signal.userAgent));
    const isBot = detectedByScore || detectedByUa;
    const effectiveScore =
      normalizedScore ?? (signal.userAgent ? (isBot ? 1 : 99) : undefined);
    const effectiveBand = computeBotScoreBand(effectiveScore);
    const classification: BotClassification = isBot
      ? effectiveBand === "likely-automated"
        ? "likely-automated"
        : "automated"
      : effectiveBand === "likely-human"
        ? "likely-human"
        : "unknown";

    return buildRequestBot({
      isBot,
      isVerifiedBot: false,
      source: "heuristic",
      capabilityLevel: "basic",
      classification,
      botScoreBand: effectiveBand,
      botScore: effectiveScore,
      signal,
    });
  }

  if (band === "not-computed" && signal.userAgent && isHeuristicBotUserAgent(signal.userAgent)) {
    return buildRequestBot({
      isBot: true,
      isVerifiedBot: false,
      source: "cloudflare",
      capabilityLevel: "full",
      classification: "automated",
      botScoreBand: "not-computed",
      botScore: normalizedScore,
      signal,
    });
  }

  const classification: BotClassification =
    band === "automated"
      ? "automated"
      : band === "likely-automated"
        ? "likely-automated"
        : band === "likely-human"
          ? "likely-human"
          : "unknown";
  const isBot =
    classification === "automated" || classification === "likely-automated";

  return buildRequestBot({
    isBot,
    isVerifiedBot: false,
    source: "cloudflare",
    capabilityLevel: "full",
    classification,
    botScoreBand: band,
    botScore: normalizedScore,
    signal,
  });
}

function buildRequestBot(input: Readonly<{
  isBot: boolean;
  isVerifiedBot: boolean;
  source: BotDetectionSource;
  capabilityLevel: BotCapabilityLevel;
  classification: BotClassification;
  botScoreBand: BotScoreBand;
  botScore: number | undefined;
  signal: BotSignal;
}>): RequestBot {
  const { signal } = input;
  return Object.freeze({
    isBot: input.isBot,
    isVerifiedBot: input.isVerifiedBot,
    source: input.source,
    capabilityLevel: input.capabilityLevel,
    classification: input.classification,
    botScoreBand: input.botScoreBand,
    ...(input.botScore !== undefined ? { botScore: input.botScore } : {}),
    ...(signal.verifiedBotCategory
      ? { verifiedBotCategory: signal.verifiedBotCategory }
      : {}),
    ...(signal.staticResource !== undefined
      ? { staticResource: signal.staticResource }
      : {}),
    ...(signal.corporateProxy !== undefined
      ? { corporateProxy: signal.corporateProxy }
      : {}),
    ...(signal.jsDetectionPassed !== undefined
      ? { jsDetectionPassed: signal.jsDetectionPassed }
      : {}),
    ...(signal.detectionIds && signal.detectionIds.length > 0
      ? { detectionIds: Object.freeze([...signal.detectionIds]) }
      : {}),
    ...(signal.ja3Hash ? { ja3Hash: signal.ja3Hash } : {}),
    ...(signal.ja4 ? { ja4: signal.ja4 } : {}),
    ...(signal.userAgent ? { userAgent: signal.userAgent } : {}),
  });
}
