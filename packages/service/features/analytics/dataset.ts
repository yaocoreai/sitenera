import { defineTelemetryDataset } from "@platform/telemetry/definition.ts";

export const siteTrafficDataset = defineTelemetryDataset({
  key: "site-traffic",
  version: 2,
  index: "siteId",
  strings: [
    "event",
    "visitorHash",
    "sessionId",
    "pageviewId",
    "path",
    "entryId",
    "source",
    "medium",
    "campaign",
    "channel",
    "device",
    "browser",
    "country",
    "referrerHost",
    "domainHost",
    "locale",
    "os",
    "action",
    "region",
  ],
  numbers: ["engagementMs", "pageSequence", "newVisitor", "engaged", "sessionStartedAt", "hour", "screen", "metric", "day", "sessionStartDay"],
});

export const analyticsChannels = [
  "direct",
  "organic-search",
  "paid-search",
  "organic-social",
  "email",
  "referral",
  "unassigned",
] as const;

const searchHosts = ["google.", "bing.", "baidu.", "duckduckgo.", "yahoo.", "yandex.", "ecosia."];
const socialHosts = ["facebook.", "instagram.", "t.co", "twitter.", "x.com", "linkedin.", "tiktok.", "reddit.", "youtube."];

export function classifyAnalyticsChannel(input: Readonly<{
  source: string;
  medium: string;
  referrerHost: string;
  clickId: boolean;
  siteHosts: readonly string[];
}>) {
  const source = input.source.trim().slice(0, 255);
  const medium = clip(input.medium).toLowerCase();
  const referrerHost = input.referrerHost.toLowerCase();
  if (input.clickId || medium === "cpc" || medium === "ppc" || medium === "paid") {
    return { source: source || "unknown", medium: medium || "cpc", channel: "paid-search" };
  }
  if (source || medium) {
    const channel = medium === "organic"
      ? "organic-search"
      : medium === "email"
        ? "email"
        : medium === "social"
          ? "organic-social"
          : medium === "referral"
            ? "referral"
            : "unassigned";
    return { source: source || "unknown", medium: medium || "unknown", channel };
  }
  if (referrerHost && input.siteHosts.some((host) => host === referrerHost)) {
    return { source: "direct", medium: "none", channel: "direct" };
  }
  if (referrerHost && searchHosts.some((host) => matchesReferrerHost(referrerHost, host))) {
    return { source: referrerHost, medium: "organic", channel: "organic-search" };
  }
  if (referrerHost && socialHosts.some((host) => matchesReferrerHost(referrerHost, host))) {
    return { source: referrerHost, medium: "social", channel: "organic-social" };
  }
  if (referrerHost) return { source: referrerHost, medium: "referral", channel: "referral" };
  return { source: "direct", medium: "none", channel: "direct" };
}

export function classifyAnalyticsClient(userAgent: string | null) {
  const value = userAgent ?? "";
  const device = /ipad|tablet/i.test(value) || (/android/i.test(value) && !/mobile/i.test(value))
    ? "tablet"
    : /mobile|iphone|android/i.test(value)
      ? "mobile"
      : value
        ? "desktop"
        : "unknown";
  const browser = /edg(?:a|ios)?\//i.test(value)
    ? "edge"
    : /chrome|crios/i.test(value)
      ? "chrome"
      : /firefox|fxios/i.test(value)
        ? "firefox"
        : /safari/i.test(value)
          ? "safari"
          : "unknown";
  const os = /iphone|ipad|ipod/i.test(value)
    ? "ios"
    : /android/i.test(value)
      ? "android"
      : /cros/i.test(value)
        ? "chromeos"
        : /windows/i.test(value)
          ? "windows"
          : /mac os x|macintosh/i.test(value)
            ? "macos"
            : /linux/i.test(value)
              ? "linux"
              : "unknown";
  return { device, browser, os };
}

const secondLevelSuffixes = new Set(["ac", "co", "com", "edu", "go", "gob", "gov", "ltd", "ne", "net", "or", "org"]);

function matchesReferrerHost(hostname: string, pattern: string) {
  const branded = pattern.endsWith(".");
  const root = branded ? pattern.slice(0, -1) : pattern;
  if (!root) return false;
  if (!branded) return hostname === root || hostname.endsWith(`.${root}`);
  const labels = hostname.split(".");
  for (let index = labels.length - 2; index >= 0; index -= 1) {
    if (labels[index] !== root) continue;
    const tail = labels[index + 1] ?? "";
    const last = labels[index + 2] ?? "";
    if (labels.length === index + 2 && /^[a-z0-9-]{2,24}$/.test(tail)) return true;
    if (labels.length === index + 3 && secondLevelSuffixes.has(tail) && /^[a-z]{2}$/.test(last)) return true;
  }
  return false;
}

function clip(value: string) {
  return value.trim().slice(0, 100);
}
