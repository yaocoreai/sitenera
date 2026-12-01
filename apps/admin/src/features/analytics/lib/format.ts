import { t, formatNumber, getLocale, msg } from "@admin/common/i18n";
import { countryOptionsForCodes } from "@admin/common/utils/countries";
import { languageOptionsForCodes } from "@admin/common/utils/languages";

const rangeStorageKey = "sitenera.analytics.range";

const channelLabels: Record<string, string> = {
  direct: msg("Direct"),
  "organic-search": msg("Organic search"),
  "paid-search": msg("Paid search"),
  "organic-social": msg("Organic social"),
  email: "Email",
  referral: msg("Referral"),
  unassigned: msg("Unassigned"),
};

const deviceLabels: Record<string, string> = {
  desktop: msg("Desktop"),
  mobile: msg("Mobile"),
  tablet: msg("Tablet"),
};

const browserLabels: Record<string, string> = {
  chrome: "Chrome",
  safari: "Safari",
  firefox: "Firefox",
  edge: "Edge",
};

const osLabels: Record<string, string> = {
  windows: "Windows",
  macos: "macOS",
  ios: "iOS",
  android: "Android",
  linux: "Linux",
  chromeos: "ChromeOS",
};

const screenLabels: Record<string, string> = {
  "0": msg("Unknown width"),
  "1": msg("Under 768"),
  "2": "768–1023",
  "3": "1024–1439",
  "4": "1440 and wider",
};

const frequencyLabels: Record<string, string> = {
  "1": "1 day",
  "2": "2 days",
  "3-6": "3–6 days",
  "7+": "7 or more days",
  "2-7": "2–7 days",
  "8-30": "8–30 days",
  "31+": "31 or more days",
};

export type DimensionKind = "page" | "channel" | "country" | "device" | "browser" | "domain" | "locale" | "os" | "screen" | "frequency" | "hour" | "scroll" | "text";

export type RankRow = Readonly<{ key: string; label: string; pageviews: number; href?: string }>;

export function chartColor(index: number) {
  return `hsl(var(--chart-${(index % 5) + 1}))`;
}

export function formatEngagement(milliseconds: number) {
  const ms = Number.isFinite(milliseconds) ? Math.max(0, milliseconds) : 0;
  const seconds = Math.round(ms / 1000);
  if (seconds <= 0) {
    return ms > 0
      ? t("{ms}ms", { ms: Math.round(ms) })
      : t("0s");
  }
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = seconds % 60;
  if (hours > 0) {
    return rest > 0
      ? t("{hours}h {minutes}m {seconds}s", { hours, minutes, seconds: rest })
      : t("{hours}h {minutes}m", { hours, minutes });
  }
  if (minutes > 0) return t("{minutes}m {seconds}s", { minutes, seconds: rest });
  return t("{seconds}s", { seconds: rest });
}

export function formatDecimal(value: number) {
  return formatNumber(value, { maximumFractionDigits: 1 });
}

export function formatPercent(part: number, whole: number) {
  if (whole <= 0) return "—";
  return `${Math.round((part / whole) * 1000) / 10}%`;
}

export function labelFromRegionOption(key: string, label: string | undefined) {
  if (!key || key === "unknown") return t("Unknown");
  if (key === "__other__") return t("Other");
  if (!label || label === key.trim().toLowerCase()) return key;
  return label;
}

export function listedOr(key: string, label: string | undefined, fallback: (key: string) => string) {
  const named = labelFromRegionOption(key, label);
  return named === key ? fallback(key) : named;
}

export function intlRegionLabel(code: string) {
  const region = code.trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(region)) return code;
  try {
    return new Intl.DisplayNames([getLocale()], { type: "region" }).of(region) ?? code;
  } catch {
    return code;
  }
}

export function intlLanguageLabel(value: string) {
  if (!value || value === "unknown") return t("Unknown");
  if (value === "__other__") return t("Other");
  const tag = value.trim().replace(/_/g, "-");
  try {
    const name = new Intl.DisplayNames([getLocale()], { type: "language" }).of(tag);
    if (!name || name.toLowerCase() === tag.toLowerCase()) return value;
    return name;
  } catch {
    return value;
  }
}

/** Enums catalog label first; falls back to Intl.DisplayNames. */
export function countryLabel(key: string) {
  const labels = new Map(countryOptionsForCodes([key]).map((option) => [option.value, option.label]));
  return listedOr(key, labels.get(key.trim().toLowerCase()), intlRegionLabel);
}

/** Enums catalog label first; falls back to Intl.DisplayNames. */
export function localeLabel(key: string) {
  const labels = new Map(languageOptionsForCodes([key]).map((option) => [option.value, option.label]));
  return listedOr(key, labels.get(key.trim().toLowerCase().replace(/_/g, "-")), intlLanguageLabel);
}

export function dimensionLabel(kind: DimensionKind, key: string) {
  if (kind === "text") return key || t("Unknown");
  if (!key || key === "unknown") return t("Unknown");
  if (key === "__other__") return t("Other");
  if (kind === "channel") return t(channelLabels[key] ?? key);
  if (kind === "device") return t(deviceLabels[key] ?? key);
  if (kind === "browser") return t(browserLabels[key] ?? key);
  if (kind === "os") return t(osLabels[key] ?? key);
  if (kind === "screen") return t(screenLabels[key] ?? key);
  if (kind === "frequency") return t(frequencyLabels[key] ?? key);
  if (kind === "hour") return `${key.padStart(2, "0")}:00`;
  if (kind === "scroll") return `${key}%`;
  if (kind === "country") return countryLabel(key);
  if (kind === "locale") return localeLabel(key);
  return key;
}

export function rankRows(rows: readonly { key: string; pageviews: number }[], kind: DimensionKind): RankRow[] {
  return rows.map((row) => ({ key: row.key, label: dimensionLabel(kind, row.key), pageviews: row.pageviews }));
}

export function chartSlices(rows: readonly RankRow[], limit = 6) {
  if (rows.length <= limit + 1) return [...rows];
  const head = rows.slice(0, limit);
  const rest = rows.slice(limit).reduce((sum, row) => sum + row.pageviews, 0);
  if (rest <= 0) return head;
  return [...head, { key: "__rest__", label: t("Rest"), pageviews: rest }];
}

export function shareBase(rows: readonly { pageviews: number }[], total: number) {
  const listed = rows.reduce((sum, row) => sum + row.pageviews, 0);
  return total > 0 && listed <= total ? total : listed;
}

export function weekSpanLabel(monday: string, from: string, to: string) {
  const start = monday > from ? monday : from;
  const sunday = shiftIsoDate(monday, 6);
  const end = sunday < to ? sunday : to;
  if (!isDate(start) || !isDate(end) || start > end) return monday;
  return start === end ? start : `${start} – ${end}`;
}

export function reportPath(path: string, range: Readonly<{ from: string; to: string }>) {
  const params = new URLSearchParams({ from: range.from, to: range.to });
  return `${path}?${params.toString()}`;
}

export function shiftDate(days: number, timeZone: string, reference = new Date()) {
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(reference);
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(today);
  if (!match) return reference.toISOString().slice(0, 10);
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + days));
  return date.toISOString().slice(0, 10);
}

export function readStoredRange() {
  try {
    const raw = sessionStorage.getItem(rangeStorageKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { from?: string; to?: string; days?: number };
    if (!isDate(parsed.from) || !isDate(parsed.to)) return null;
    return { from: parsed.from, to: parsed.to, days: parsed.days };
  } catch {
    return null;
  }
}

export function storeRange(range: Readonly<{ from: string; to: string; days?: number }>) {
  try {
    sessionStorage.setItem(rangeStorageKey, JSON.stringify(range));
  } catch {
    return undefined;
  }
}

function shiftIsoDate(day: string, amount: number) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!match) return day;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + amount));
  return date.toISOString().slice(0, 10);
}

function isDate(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
}
