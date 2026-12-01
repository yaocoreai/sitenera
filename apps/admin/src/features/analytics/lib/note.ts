import { t } from "@admin/common/i18n/text";
import { msg } from "@admin/common/i18n";

const closedDayNote = msg("Days with no live page views use saved daily totals. Those days have pages, languages, and channels only.");
const archivedCountryNote = msg("Days without live page views use saved daily totals for pages, languages, and channels. The country report also includes available archived data.");

const telemetryQueryNotes = [
  msg("Telemetry SQL API is not configured"),
  msg("Telemetry query failed"),
];

const analyticsNotes = [
  msg("The range crosses the 90-day telemetry window. Unique users are unavailable. Pages, languages, and channels combine daily totals with the live window. Screen width, time on each page, behavior, search, retention, and hourly counts are omitted."),
  msg("Pages, languages, and channels are daily totals for this range. Other dimensions stay in the 90-day detail, including Screen width, time on each page, behavior, search, retention, and hourly counts."),
  closedDayNote,
  msg("Comparisons are unavailable for sampled traffic."),
  msg("Saved daily totals are not used for gaps in sampled traffic."),
  msg("Saved daily totals may use earlier counting rules."),
  msg("Some saved daily totals use a different timezone."),
  msg("No saved daily totals are available for this period."),
  msg("Retention is calculated for ranges up to 31 days."),
  msg("Retention is omitted when the visitor list is sampled or reaches the 1000-row limit."),
  msg("Action counts stop at 1000 event and action pairs."),
  ...telemetryQueryNotes,
].sort((left, right) => right.length - left.length);

export function hasAnalyticsTelemetryIssue(note: string | undefined) {
  return Boolean(note && splitAnalyticsNote(note).some((part) => telemetryQueryNotes.includes(part)));
}

export function translateAnalyticsNote(note: string, countriesIncludeArchive = false) {
  return splitAnalyticsNote(note).map((part) => {
    return t(part === closedDayNote && countriesIncludeArchive ? archivedCountryNote : part);
  }).join(" ");
}

export function splitAnalyticsNote(note: string) {
  const parts: string[] = [];
  let rest = note.trim();
  while (rest) {
    const match = analyticsNotes.find((item) => rest === item || rest.startsWith(`${item} `));
    if (match) {
      parts.push(match);
      rest = rest.slice(match.length).trim();
      continue;
    }
    const next = analyticsNotes
      .map((item) => rest.indexOf(item))
      .filter((index) => index > 0)
      .sort((left, right) => left - right)[0];
    if (next == null) {
      parts.push(rest);
      break;
    }
    const head = rest.slice(0, next).trim();
    if (head) parts.push(head);
    rest = rest.slice(next).trim();
  }
  return parts;
}
