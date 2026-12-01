export { isTimeZone } from "../../common/time/zone.ts";

export const analyticsMaxRangeDays = 3660;

export function localDaySpan(from: string, to: string) {
  const start = Date.parse(`${from}T00:00:00Z`);
  const end = Date.parse(`${to}T00:00:00Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return 0;
  return Math.round((end - start) / 86_400_000) + 1;
}

export function localHour(date: Date, timeZone: string) {
  const hour = Number(new Intl.DateTimeFormat("en-US", { timeZone, hour: "2-digit", hourCycle: "h23" }).formatToParts(date).find((part) => part.type === "hour")?.value);
  if (!Number.isInteger(hour)) return 0;
  return hour === 24 ? 0 : hour;
}

export function analyticsDayNumber(day: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(day) ? Number(day.replaceAll("-", "")) : 0;
}

export function analyticsDayText(value: unknown) {
  const text = String(Math.trunc(typeof value === "number" ? value : Number(value)));
  if (!/^\d{8}$/.test(text)) return "";
  return `${text.slice(0, 4)}-${text.slice(4, 6)}-${text.slice(6, 8)}`;
}

export function firstRetainedLocalDay(now: Date, timeZone: string, retentionDays = 90) {
  const cutoff = now.getTime() - retentionDays * 24 * 60 * 60 * 1000;
  const day = localDay(new Date(cutoff), timeZone);
  if (localDayUtcRange(day, timeZone).start.getTime() >= cutoff) return day;
  return nextLocalDay(day);
}

export function localDay(date: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const read = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return `${read("year")}-${read("month")}-${read("day")}`;
}

export function nextLocalDay(day: string) {
  const [year, month, date] = day.split("-").map(Number);
  const next = new Date(Date.UTC(year, month - 1, date + 1));
  return next.toISOString().slice(0, 10);
}

export function localDayUtcRange(day: string, timeZone: string) {
  const start = utcInstantForLocalMidnight(day, timeZone);
  const end = utcInstantForLocalMidnight(nextLocalDay(day), timeZone);
  return { start, end };
}

export function timestampLiteral(date: Date) {
  return date.toISOString().slice(0, 19).replace("T", " ");
}

export function previousLocalDay(day: string) {
  const [year, month, date] = day.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, date - 1)).toISOString().slice(0, 10);
}

export function previousCalendarYear(day: string) {
  const [year, month, date] = day.split("-").map(Number);
  const shifted = new Date(Date.UTC(year - 1, month - 1, date));
  if (shifted.getUTCMonth() === month - 1) return shifted.toISOString().slice(0, 10);
  return new Date(Date.UTC(year - 1, month, 0)).toISOString().slice(0, 10);
}

function utcInstantForLocalMidnight(day: string, timeZone: string) {
  const [year, month, date] = day.split("-").map(Number);
  const nominal = Date.UTC(year, month - 1, date);
  let utc = nominal;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const next = nominal - zoneOffset(new Date(utc), timeZone);
    if (next === utc) {
      const instant = new Date(utc);
      if (localDay(new Date(utc - 1), timeZone) < day) return instant;
      break;
    }
    utc = next;
  }
  let before = nominal / 1_000 - 36 * 3_600;
  let after = nominal / 1_000 + 36 * 3_600;
  while (after - before > 1) {
    const middle = Math.floor((before + after) / 2);
    if (localDay(new Date(middle * 1_000), timeZone) < day) before = middle;
    else after = middle;
  }
  return new Date(after * 1_000);
}

function zoneOffset(date: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(date);
  const read = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  const hour = read("hour") === 24 ? 0 : read("hour");
  const asUtc = Date.UTC(read("year"), read("month") - 1, read("day"), hour, read("minute"), read("second"));
  return asUtc - date.getTime();
}
