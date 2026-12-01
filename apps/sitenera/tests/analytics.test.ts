import { translationSourceIntentTable } from "@service/common/translation/source-intent-table.ts";
import { testDouble } from "./test-double.ts";
import { installEntityFixture, installResetFixture } from "./cms-entity-fixture.ts";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { CookieJar } from "jsdom";
import { configTables } from "@service/common/config/tables.ts";
import { hasPaidClickId, paidClickProvider, readAnalyticsAcquisition } from "@service/features/analytics/campaign.ts";
import { normalizeAnalyticsPath } from "@service/features/analytics/path.ts";
import { analyticsCollectTransport, analyticsLocale, analyticsPageEntryId, boundedAnalyticsEngagementMs, classifyAnalyticsForm, planAnalyticsHide, takeAnalyticsEventSlot } from "@service/features/analytics/browser.ts";
import { analyticsSearchField, recordLayoutShift } from "@platform/theme/analytics/browser.ts";
import { continueAnalyticsSession, mergeAnalyticsSession, recallAnalyticsSession } from "@service/features/analytics/session.ts";
import { openDuckDBTelemetry } from "@platform/telemetry/duckdb.ts";
import type { TelemetryEngine } from "@platform/telemetry/engine.ts";
import type { TelemetryPoint } from "@platform/telemetry/definition.ts";
import { DatabaseConstraintError } from "@platform/database/error.ts";
import { createSqliteDatabase, loadSqliteConstructor } from "@platform/database/sqlite.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import type { Cache } from "@platform/cache/contracts.ts";
import type { CryptoService } from "@service/common/crypto/contracts.ts";
import type { Database } from "@platform/capability/contracts.ts";
import { createRequestCookies } from "@service/common/route/cookie.ts";
import { analyticsTables } from "@service/features/analytics/tables.ts";
import { classifyAnalyticsChannel, classifyAnalyticsClient, siteTrafficDataset } from "@service/features/analytics/dataset.ts";
import { collectAnalyticsHit } from "@service/features/analytics/collect.ts";
import { analyticsConsentCookieName } from "@service/features/analytics/consent.ts";
import { analyticsRollupClock, closeAnalyticsPeriods, saveAnalyticsRollup } from "@service/features/analytics/rollup.ts";
import { analyticsRollupSchedule } from "@service/features/analytics/background.ts";
import { computeScheduleCronTiming } from "@service/common/schedule/sync.ts";
import { classifyBackgroundError, PermanentBackgroundError } from "@service/common/queue/error.ts";
import { isWorkersPlatformLimitError } from "@service/common/queue/persistence.ts";
import { readAnalyticsOverview } from "@service/features/analytics/report.ts";
import { querySiteTraffic } from "@service/features/analytics/queries.ts";
import { cmsSiteOwnerId } from "@service/features/cms/site/document.ts";
import { readAnalyticsSettings, writeAnalyticsSettings } from "@service/features/analytics/settings.ts";
import { analyticsValidator } from "@service/features/analytics/validator.ts";
import { analyticsDayNumber, analyticsDayText, firstRetainedLocalDay, localDay, localDaySpan, localDayUtcRange, localHour, nextLocalDay, previousCalendarYear, previousLocalDay } from "@service/features/analytics/time.ts";
import { chartSlices, countryLabel, dimensionLabel, formatEngagement, formatPercent, intlLanguageLabel, labelFromRegionOption, listedOr, localeLabel, shareBase, weekSpanLabel } from "@admin/features/analytics/lib/format.ts";
import { chatTables } from "@service/features/chat/tables.ts";
import { cmsTables } from "@service/features/cms/tables.ts";
import { createCmsSiteService, discardCmsSite } from "@service/features/cms/site/service.ts";
import { createCmsConsentService } from "@service/features/cms/consent/service.ts";

describe("analytics rules", () => {
  it("uses the single site when no site id is supplied", async () => {
    const opened = await openDatabase();
    try {
      await createCmsSiteService(opened.database).create(siteInput());
      assert.equal((await readAnalyticsSettings(opened.database)).siteId, cmsSiteOwnerId);
    } finally {
      await opened.close();
    }
  });

  it("reads analytics settings once until a write updates the same cache", async () => {
    const opened = await openDatabase();
    try {
      await createCmsSiteService(opened.database).create(siteInput());
      await writeAnalyticsSettings(opened.database, { siteId: cmsSiteOwnerId, consent: "required", timezone: "UTC" });
      let reads = 0;
      const prepare = opened.database.prepare.bind(opened.database);
      const database = {
        prepare(sql: string) {
          if (normalizedSql(sql).includes("from analytics_settings")) reads += 1;
          return prepare(sql);
        },
      } as typeof opened.database;
      const stored = new Map<string, string>();
      const cache = {
        async get(key: string) { return stored.get(key) ?? null; },
        async put(key: string, value: string) { stored.set(key, value); },
        async delete(key: string) { stored.delete(key); },
        async getMany(keys: readonly string[]) { return keys.map((key) => stored.get(key) ?? null); },
        async list() { return [...stored.keys()]; },
      };
      const first = await readAnalyticsSettings(database, cmsSiteOwnerId, cache);
      const second = await readAnalyticsSettings(database, cmsSiteOwnerId, cache);
      assert.equal(first.consent, "required");
      assert.equal(first.timezone, "UTC");
      assert.equal(second.revision, first.revision);
      assert.equal(reads, 1);
      const saved = await writeAnalyticsSettings(opened.database, { siteId: cmsSiteOwnerId, consent: "exempt", timezone: "America/New_York" }, cache);
      const third = await readAnalyticsSettings(database, cmsSiteOwnerId, cache);
      assert.equal(third.consent, "exempt");
      assert.equal(third.timezone, "America/New_York");
      assert.equal(third.revision, saved.revision);
      assert.equal(reads, 1);
    } finally {
      await opened.close();
    }
  });
  it("closes from the execution time when a scheduled tick is late or early", () => {
    const executed = new Date("2026-06-18T12:00:00.000Z");
    assert.equal(analyticsRollupClock("2026-06-15T15:15:00.000Z", executed).toISOString(), executed.toISOString());
    assert.equal(analyticsRollupClock("2026-06-19T15:15:00.000Z", executed).toISOString(), executed.toISOString());
    assert.equal(analyticsRollupSchedule.key, "analytics.rollup");
    assert.equal(analyticsRollupSchedule.revision, 2);
    assert.equal(analyticsRollupSchedule.cron, "15 * * * *");
    assert.equal(analyticsRollupSchedule.replaySafety, "idempotent");
    const early = computeScheduleCronTiming(analyticsRollupSchedule.cron, "2026-10-30T08:14:00.000Z");
    const exact = computeScheduleCronTiming(analyticsRollupSchedule.cron, "2026-10-30T08:15:00.000Z");
    const late = computeScheduleCronTiming(analyticsRollupSchedule.cron, "2026-10-30T08:16:00.000Z");
    assert.equal(early.intervalSeconds, 3_600);
    assert.equal(early.nextRunAt, "2026-10-30T08:15:00.000Z");
    assert.equal(early.anchorAt, "2026-10-30T07:15:00.000Z");
    assert.equal(exact.intervalSeconds, 3_600);
    assert.equal(exact.nextRunAt, "2026-10-30T09:15:00.000Z");
    assert.equal(exact.anchorAt, "2026-10-30T08:15:00.000Z");
    assert.equal(late.intervalSeconds, 3_600);
    assert.equal(late.nextRunAt, "2026-10-30T09:15:00.000Z");
    assert.equal(late.anchorAt, "2026-10-30T08:15:00.000Z");
    const beforeMidnight = computeScheduleCronTiming(analyticsRollupSchedule.cron, "2026-10-30T23:14:00.000Z");
    const afterMidnight = computeScheduleCronTiming(analyticsRollupSchedule.cron, "2026-10-30T23:16:00.000Z");
    assert.equal(beforeMidnight.nextRunAt, "2026-10-30T23:15:00.000Z");
    assert.equal(beforeMidnight.anchorAt, "2026-10-30T22:15:00.000Z");
    assert.equal(afterMidnight.nextRunAt, "2026-10-31T00:15:00.000Z");
    assert.equal(afterMidnight.anchorAt, "2026-10-30T23:15:00.000Z");
    assert.equal(isWorkersPlatformLimitError(new Error("Too many subrequests")), true);
    assert.equal(isWorkersPlatformLimitError(new Error("too many requests")), true);
    assert.equal(isWorkersPlatformLimitError(new Error("D1_ERROR: UNIQUE constraint failed")), false);
    assert.equal(classifyBackgroundError(new Error("Too many subrequests"), "idempotent").kind, "retry");
    assert.equal(classifyBackgroundError(new PermanentBackgroundError("Schedule analytics.rollup reached its retry limit: Too many subrequests"), "idempotent").kind, "failed");
  });

  it("adds daily pageview sums when the driver returns them as text", async () => {
    const entryId = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
    const database = {
      prepare(sql: string) {
        let bound: unknown[] = [];
        return {
          bind(...values: unknown[]) {
            bound = values;
            return this;
          },
          async first() {
            if (normalizedSql(sql).includes("from analytics_settings")) {
              return { id: "default", consent: "required", timezone: "UTC", revision: 1 };
            }
            return null;
          },
          async all() {
            if (normalizedSql(sql).includes("sum(pageviews)")) {
              return {
                results: [
                  { timezone: "UTC", dimension_type: "entry", dimension_key: entryId, pageviews: "10", updated_at: "2019-01-02T00:00:00.000Z" },
                  { timezone: "UTC", dimension_type: "entry", dimension_key: "__other__", pageviews: "5", updated_at: "2019-01-02T00:00:00.000Z" },
                  { timezone: "UTC", dimension_type: "locale", dimension_key: "en", pageviews: "8.0000", updated_at: "2019-01-02T00:00:00.000Z" },
                ],
              };
            }
            if (normalizedSql(sql).includes("dimension_type = ?") && bound.includes("site")) {
              return {
                results: [
                  { timezone: "UTC", period_start: "2019-01-01", pageviews: "4", sessions: "2", engaged_sessions: "1", new_visitors: "1", engagement_ms: "10", unique_users: "3", users_available: "1", sampled: "0", updated_at: "2019-01-02T00:00:00.000Z" },
                  { timezone: "UTC", period_start: "2019-01-02", pageviews: "6", sessions: "1", engaged_sessions: "0", new_visitors: "0", engagement_ms: "5", unique_users: "2", users_available: "0", sampled: "1", updated_at: "2019-01-02T00:00:00.000Z" },
                ],
              };
            }
            return { results: [] };
          },
        };
      },
    } as unknown as Database;
    const report = await readAnalyticsOverview(database, idleTelemetry(), { siteId: "site", from: "2019-01-01", to: "2019-01-02" });
    assert.equal(report.pages.find((row) => row.key === entryId)?.pageviews, 10);
    assert.equal(report.pages.find((row) => row.key === "__other__")?.pageviews, 5);
    assert.equal(report.locales.find((row) => row.key === "en")?.pageviews, 8);
    assert.equal(report.totals.pageviews, 10);
    assert.equal(report.totals.sessions, 3);
    assert.equal(report.totals.engagedSessions, 1);
    assert.equal(report.totals.newVisitors, 1);
    assert.equal(report.totals.engagementMs, 15);
    assert.equal(report.sampled, true);
    assert.equal(report.series.find((row) => row.day === "2019-01-01")?.pageviews, 4);
    assert.equal(report.series.find((row) => row.day === "2019-01-01")?.users, 3);
    assert.equal(report.series.find((row) => row.day === "2019-01-02")?.pageviews, 6);
    assert.equal(report.series.find((row) => row.day === "2019-01-02")?.users, null);
  });

  it("keeps a closed day when the driver returns the close flags as text", async () => {
    const opened = await openDatabase();
    const directory = await mkdtemp(join(tmpdir(), "sitenera-analytics-text-flags-"));
    const telemetry = await openDuckDBTelemetry(join(directory, "telemetry.duckdb"));
    let queries = 0;
    let closedDayReads = 0;
    const counting = {
      ...telemetry,
      async query(...args: Parameters<TelemetryEngine["query"]>) {
        queries += 1;
        return telemetry.query(...args);
      },
    };
    const database = new Proxy(opened.database, {
      get(target, prop, receiver) {
        if (prop !== "prepare") return Reflect.get(target, prop, receiver);
        return (sql: string) => {
          const statement = target.prepare(sql);
          if (normalizedSql(sql).includes("select period_start from analytics_rollups") && /final = (?:1|\?)/.test(normalizedSql(sql))) {
            return { bind() { return this; }, async all() { return { results: [] }; } };
          }
          if (!normalizedSql(sql).includes("select pageviews, sessions, final, totals_applied")) return statement;
          return {
            bind(...values: unknown[]) { if (values[1] === "2026-06-14") closedDayReads += 1; return this; },
            async first() { return { pageviews: "42", final: "1", totals_applied: "1" }; },
          };
        };
      },
    });
    try {
      const site = await createCmsSiteService(opened.database).create(siteInput("text-flags.example"));
      await writeAnalyticsSettings(opened.database, { siteId: site.id, consent: "exempt", timezone: "UTC" });
      await insertRollup(opened.database, site.id, "day", "2026-06-14", 7, 1);
      await telemetry.write(siteTrafficDataset, [
        traffic(site.id, new Date("2026-06-14T01:00:00Z"), "page_view", "text-flag-view", "/pricing", 1),
      ]);
      await closeAnalyticsPeriods(database, counting, new Date("2026-06-16T12:00:00Z"));
      const day = await opened.database.prepare(
        "select pageviews, final, totals_applied from analytics_rollups where grain = 'day' and dimension_type = 'site' and period_start = '2026-06-14'",
      ).first<{ pageviews: number; final: number; totals_applied: number }>();
      assert.equal(day?.pageviews, 7);
      assert.equal(day?.final, 1);
      assert.equal(day?.totals_applied, 1);
      assert.ok(closedDayReads > 0);
      assert.equal(queries, 0);
    } finally {
      await telemetry.close();
      await opened.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("recomputes a day when only one close flag is returned as text", async () => {
    const opened = await openDatabase();
    const directory = await mkdtemp(join(tmpdir(), "sitenera-analytics-text-one-flag-"));
    const telemetry = await openDuckDBTelemetry(join(directory, "telemetry.duckdb"));
    const database = new Proxy(opened.database, {
      get(target, prop, receiver) {
        if (prop !== "prepare") return Reflect.get(target, prop, receiver);
        return (sql: string) => {
          const statement = target.prepare(sql);
          if (normalizedSql(sql).includes("select period_start from analytics_rollups") && /final = (?:1|\?)/.test(normalizedSql(sql))) {
            return { bind() { return this; }, async all() { return { results: [] }; } };
          }
          if (!normalizedSql(sql).includes("select pageviews, sessions, final, totals_applied")) return statement;
          return {
            bind() { return this; },
            async first() { return { pageviews: "7", final: "1", totals_applied: "0" }; },
          };
        };
      },
    });
    try {
      const site = await createCmsSiteService(opened.database).create(siteInput("text-one-flag.example"));
      await writeAnalyticsSettings(opened.database, { siteId: site.id, consent: "exempt", timezone: "UTC" });
      await insertRollup(opened.database, site.id, "day", "2026-06-14", 7, 1, { final: 1, totalsApplied: 0 });
      await telemetry.write(siteTrafficDataset, [
        traffic(site.id, new Date("2026-06-14T01:00:00Z"), "page_view", "text-one-flag-view", "/pricing", 1),
      ]);
      await closeAnalyticsPeriods(database, telemetry, new Date("2026-06-16T12:00:00Z"));
      const day = await opened.database.prepare(
        "select pageviews, final, totals_applied from analytics_rollups where grain = 'day' and dimension_type = 'site' and period_start = '2026-06-14'",
      ).first<{ pageviews: number; final: number; totals_applied: number }>();
      assert.equal(day?.pageviews, 1);
      assert.equal(day?.final, 1);
      assert.equal(day?.totals_applied, 1);
    } finally {
      await telemetry.close();
      await opened.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("starts the live window on the first local day still inside retention", () => {
    assert.equal(firstRetainedLocalDay(new Date("2026-06-15T12:00:00Z"), "UTC"), "2026-03-18");
    assert.equal(firstRetainedLocalDay(new Date("2026-06-15T00:00:00Z"), "UTC"), "2026-03-17");
    assert.equal(firstRetainedLocalDay(new Date("2026-06-15T03:00:00Z"), "America/New_York"), "2026-03-17");
  });

  it("maps February 29 onto February 28 of the previous year", () => {
    assert.equal(previousCalendarYear("2024-02-29"), "2023-02-28");
    assert.equal(previousCalendarYear("2024-03-01"), "2023-03-01");
    assert.equal(dimensionLabel("text", "unknown"), "unknown");
    assert.equal(dimensionLabel("page", "unknown"), "Unknown");
    assert.equal(labelFromRegionOption("US-CA", "California (US-CA)"), "California (US-CA)");
    assert.equal(labelFromRegionOption("US-ZZ", "us-zz"), "US-ZZ");
    assert.equal(labelFromRegionOption("unknown", "unknown"), "Unknown");
    assert.equal(formatEngagement(0), "0s");
    assert.equal(formatEngagement(400), "400ms");
    assert.equal(formatEngagement(1500), "2s");
    assert.equal(formatEngagement(3_600_000), "1h 0m");
    assert.equal(formatEngagement(3_659_000), "1h 0m 59s");
    assert.equal(formatEngagement(3_661_000), "1h 1m 1s");
    assert.equal(countryLabel("US"), "United States (US)");
    assert.equal(localeLabel("en-us"), "American English");
    assert.equal(localeLabel("en"), "English");
    assert.equal(dimensionLabel("locale", ""), "Unknown");
    assert.equal(dimensionLabel("locale", "unknown"), "Unknown");
    assert.equal(dimensionLabel("channel", ""), "Unknown");
    assert.equal(dimensionLabel("hour", "0"), "00:00");
    assert.equal(dimensionLabel("hour", "1"), "01:00");
    assert.equal(dimensionLabel("hour", "22"), "22:00");
    assert.equal(dimensionLabel("locale", "__other__"), "Other");
    assert.equal(dimensionLabel("channel", "__other__"), "Other");
    assert.equal(localeLabel(""), "Unknown");
    assert.equal(localeLabel("unknown"), "Unknown");
    assert.equal(localeLabel("__other__"), "Other");
    assert.equal(listedOr("en", "en", intlLanguageLabel), "English");
    assert.equal(listedOr("en-us", "American English", intlLanguageLabel), "American English");
    assert.equal(listedOr("unknown", "unknown", intlLanguageLabel), "Unknown");
    assert.equal(weekSpanLabel("2026-10-19", "2026-10-22", "2026-10-28"), "2026-10-22 – 2026-10-25");
    assert.equal(weekSpanLabel("2026-10-26", "2026-10-22", "2026-10-28"), "2026-10-26 – 2026-10-28");
    assert.equal(weekSpanLabel("2026-10-19", "2026-10-19", "2026-10-25"), "2026-10-19 – 2026-10-25");
    assert.equal(weekSpanLabel("2020-12-28", "2020-12-31", "2021-01-04"), "2020-12-31 – 2021-01-03");
    assert.equal(weekSpanLabel("2021-01-04", "2020-12-31", "2021-01-04"), "2021-01-04");
    assert.equal(weekSpanLabel("2020-12-28", "2021-01-03", "2021-01-03"), "2021-01-03");
    assert.equal(shareBase([{ pageviews: 4 }, { pageviews: 6 }], 20), 20);
    assert.equal(shareBase([{ pageviews: 4 }, { pageviews: 6 }], 5), 10);
    assert.equal(shareBase([{ pageviews: 4 }], 0), 4);
    assert.equal(shareBase([], 0), 0);
    assert.equal(formatPercent(0, 0), "—");
    assert.equal(formatPercent(1, 3), "33.3%");
    assert.equal(formatPercent(2, 3), "66.7%");
    const channels = ["direct", "organic-search", "paid-search", "organic-social", "email", "referral", "unassigned"].map((key, index) => ({ key, label: key, pageviews: 7 - index }));
    const named = chartSlices(channels);
    assert.equal(named.length, 7);
    assert.equal(named[6]?.label, "unassigned");
    const folded = chartSlices(Array.from({ length: 8 }, (_, index) => ({ key: String(index), label: `n${index}`, pageviews: 8 - index })));
    assert.equal(folded.at(-1)?.label, "Rest");
    assert.equal(folded.at(-1)?.pageviews, 3);
  });

  it("normalizes paths and keeps language prefixes", () => {
    assert.equal(normalizeAnalyticsPath("/en-us/"), "/en-us");
    assert.equal(normalizeAnalyticsPath("/path/"), "/path");
    assert.equal(normalizeAnalyticsPath("//a///b/"), "/a/b");
    assert.equal(normalizeAnalyticsPath("/"), "/");
    assert.equal(normalizeAnalyticsPath("/user@example"), undefined);
    assert.equal(normalizeAnalyticsPath("/%40secret"), undefined);
    assert.equal(normalizeAnalyticsPath("/files%5Csecret"), undefined);
    assert.equal(normalizeAnalyticsPath("/pricing%3Futm_source=secret"), "/pricing");
  });

  it("accepts the beacon fields the browser sends", () => {
    const parsed = analyticsValidator.collect.safeParse({
      nonce: "11111111-1111-4111-8111-111111111111",
      sessionId: "22222222-2222-4222-8222-222222222222",
      pageviewId: "33333333-3333-4333-8333-333333333333",
      path: "/pricing",
      pageSequence: 1,
      engagementMs: 0,
      engaged: 0,
      source: "google",
      medium: "",
      campaign: "",
      referrerHost: "www.google.com",
      clickId: false,
      locale: "en",
      sessionStartDay: "",
      sessionStartedAt: 0,
      channel: "",
      leave: false,
    });
    assert.equal(parsed.success, true);
    const rejected = analyticsValidator.collect.safeParse({
      nonce: "11111111-1111-4111-8111-111111111111",
      sessionId: "22222222-2222-4222-8222-222222222222",
      pageviewId: "33333333-3333-4333-8333-333333333333",
      path: "/pricing",
      pageSequence: 1,
      engagementMs: 0,
      engaged: 0,
      newSession: true,
    });
    assert.equal(rejected.success, false);
  });

  it("rotates a session after 30 minutes and reads UTM", () => {
    const started = continueAnalyticsSession(undefined, 1_000, () => "session");
    const next = continueAnalyticsSession({ ...started, lastSeenAt: 1_000, pageSequence: 1 }, 1_000 + 29 * 60 * 1000, () => "other");
    assert.equal(next.id, "session");
    assert.equal(next.pageSequence, 2);
    const expired = continueAnalyticsSession(next, next.lastSeenAt + 30 * 60 * 1000, () => "fresh");
    const kept = mergeAnalyticsSession(next, { ...started, lastSeenAt: 1_000 });
    assert.equal(kept?.pageSequence, 2);
    assert.equal(kept?.lastSeenAt, next.lastSeenAt);
    assert.equal(mergeAnalyticsSession(expired, { ...next, lastSeenAt: expired.lastSeenAt + 1_000 }), undefined);
    assert.equal(mergeAnalyticsSession(next, expired)?.id, "fresh");
    assert.equal(expired.id, "fresh");
    assert.equal(expired.pageSequence, 1);
    const laterPage = { ...next, sessionStartDay: "", sessionStartedAt: 0, source: "", medium: "", campaign: "", channel: "" };
    const remembered = recallAnalyticsSession(laterPage, { ...started, sessionStartDay: "2026-10-21", sessionStartedAt: 1_000, source: "google", medium: "organic", campaign: "fall", channel: "organic-search" });
    assert.equal(remembered.sessionStartDay, "2026-10-21");
    assert.equal(remembered.sessionStartedAt, 1_000);
    assert.equal(remembered.channel, "organic-search");
    assert.equal(recallAnalyticsSession(laterPage, { ...remembered, id: "other" }).sessionStartDay, "");
    assert.equal(boundedAnalyticsEngagementMs(3_600_001), 3_600_000);
    assert.equal(boundedAnalyticsEngagementMs(1_500), 1_500);
    assert.equal(boundedAnalyticsEngagementMs(0), 0);
    assert.equal(analyticsCollectTransport(0, false), "fetch");
    assert.equal(analyticsCollectTransport(0, true), "beacon");
    assert.equal(analyticsCollectTransport(1_500, true), "beacon");
    assert.equal(analyticsLocale("en-US"), "en-us");
    assert.equal(analyticsLocale(`${"zh-hans-x-".repeat(4)}extra`), "");
    assert.equal(analyticsPageEntryId("00000000-0000-4000-8000-0000000000C2"), "00000000-0000-4000-8000-0000000000C2");
    assert.equal(analyticsPageEntryId("entry"), "");
    assert.equal(analyticsPageEntryId(""), "");
    assert.equal(analyticsPageEntryId("  00000000-0000-4000-8000-0000000000c2  "), "");
    assert.deepEqual(classifyAnalyticsForm({ role: "search", fieldName: "q", fieldValue: "pricing", emptyMarked: false, conversion: "", formName: "" }), { kind: "search", action: "pricing" });
    assert.deepEqual(classifyAnalyticsForm({ role: "search", fieldName: "q", fieldValue: "pricing", emptyMarked: true, conversion: "", formName: "" }), { kind: "search-empty", action: "pricing" });
    assert.equal(classifyAnalyticsForm({ role: "search", fieldName: "", fieldValue: "", emptyMarked: false, conversion: "signup", formName: "join" }), undefined);
    assert.deepEqual(analyticsSearchField("search", [
      { name: "ticket", type: "hidden", value: "abc" },
      { name: "keyword", type: "text", value: "widget" },
    ]), { name: "keyword", type: "text", value: "widget" });
    assert.deepEqual(analyticsSearchField("", [
      { name: "keyword", type: "text", value: "widget" },
      { name: "q", type: "search", value: "pricing" },
    ]), { name: "q", type: "search", value: "pricing" });
    assert.equal(analyticsSearchField("", [{ name: "keyword", type: "text", value: "widget" }]), undefined);
    assert.deepEqual(classifyAnalyticsForm({ role: "", fieldName: "", fieldValue: "", emptyMarked: false, conversion: "", formName: "" }), { kind: "conversion", action: "form" });
    const slots = { interactions: 0, errors: 0 };
    for (let index = 0; index < 40; index += 1) assert.equal(takeAnalyticsEventSlot("click", slots), true);
    assert.equal(takeAnalyticsEventSlot("click", slots), false);
    assert.equal(takeAnalyticsEventSlot("vital", slots), true);
    for (let index = 0; index < 10; index += 1) assert.equal(takeAnalyticsEventSlot("error", slots), true);
    assert.equal(takeAnalyticsEventSlot("error", slots), false);
    assert.equal(analyticsValidator.collect.safeParse({
      nonce: "11111111-1111-4111-8111-111111111111",
      sessionId: "22222222-2222-4222-8222-222222222222",
      pageviewId: "33333333-3333-4333-8333-333333333333",
      path: "/",
      pageSequence: 1,
      engagementMs: 0,
      engaged: 0,
      locale: analyticsLocale(`${"zh-hans-x-".repeat(4)}extra`),
    }).success, true);
    const failedHide = planAnalyticsHide({
      visibleSince: 1,
      now: 7_200_001,
      sentEngagement: 0,
      markedEngaged: false,
      pageSequence: 1,
      sessionStartDay: "2026-10-21",
      delivered: false,
    });
    assert.equal(failedHide.accepted, false);
    assert.equal(failedHide.visibleSince, 0);
    assert.equal(failedHide.pendingMs, 7_200_000);
    assert.equal(failedHide.markedEngaged, false);
    assert.equal(failedHide.reported, 3_600_000);
    const sentHide = planAnalyticsHide({ ...failedHide, pendingMs: 0, visibleSince: 1, now: 7_200_001, sentEngagement: 0, markedEngaged: false, pageSequence: 1, sessionStartDay: "2026-10-21", delivered: true });
    assert.equal(sentHide.accepted, true);
    assert.equal(sentHide.visibleSince, 0);
    assert.equal(sentHide.sentEngagement, 7_200_000);
    assert.equal(sentHide.markedEngaged, true);
    const secondPage = planAnalyticsHide({ visibleSince: 0, now: 5_000, sentEngagement: 0, markedEngaged: false, pageSequence: 2, sessionStartDay: "2026-10-21", delivered: true });
    assert.equal(secondPage.wantEngaged, true);
    assert.equal(secondPage.reported, 0);
    assert.equal(secondPage.accepted, true);
    const resumed = planAnalyticsHide({ visibleSince: 80_000, now: 95_000, pendingMs: 10_000, sentEngagement: 0, markedEngaged: false, pageSequence: 1, sessionStartDay: "2026-10-21", delivered: true });
    assert.equal(resumed.reported, 25_000);
    assert.equal(resumed.sentEngagement, 25_000);
    assert.equal(resumed.pendingMs, 0);
    const campaign = readAnalyticsAcquisition({
      search: "?utm_source=newsletter&utm_medium=email&utm_campaign=spring&gclid=secret",
      referrer: "https://news.example/story",
      clickId: hasPaidClickId("?gclid=secret"),
    });
    assert.equal(campaign.source, "newsletter");
    assert.equal(campaign.medium, "email");
    assert.equal(campaign.campaign, "spring");
    assert.equal(campaign.referrerHost, "");
    assert.equal(paidClickProvider("?gclid=secret"), "google");
    assert.equal(paidClickProvider("?fbclid=secret"), "meta");
    assert.equal(paidClickProvider("?msclkid=secret"), "microsoft");
    assert.equal(readAnalyticsAcquisition({ search: "?fbclid=secret", referrer: "https://m.facebook.com/post", clickId: true }).source, "meta");
    assert.equal(readAnalyticsAcquisition({ search: "?msclkid=secret", referrer: "https://www.bing.com/search", clickId: true }).source, "microsoft");
    const longSource = "s".repeat(120);
    assert.equal(readAnalyticsAcquisition({ search: `?utm_source=${longSource}&utm_medium=${"m".repeat(120)}&utm_campaign=${"c".repeat(120)}`, referrer: "", clickId: false }).source, longSource);
    assert.equal(readAnalyticsAcquisition({ search: `?utm_source=${longSource}&utm_medium=${"m".repeat(120)}&utm_campaign=${"c".repeat(120)}`, referrer: "", clickId: false }).medium, "m".repeat(100));
    assert.equal(readAnalyticsAcquisition({ search: `?utm_source=${"s".repeat(300)}`, referrer: "", clickId: false }).source, "s".repeat(255));
  });

  it("does not treat another host of the same site as a referral", () => {
    const same = classifyAnalyticsChannel({
      source: "",
      medium: "",
      referrerHost: "www.example.com",
      clickId: false,
      siteHosts: ["example.com", "www.example.com"],
    });
    assert.equal(same.channel, "direct");
    const paid = classifyAnalyticsChannel({
      source: "",
      medium: "",
      referrerHost: "google.com",
      clickId: true,
      siteHosts: ["example.com"],
    });
    assert.equal(paid.channel, "paid-search");
    assert.equal(paid.source, "unknown");
    const meta = classifyAnalyticsChannel({ source: "meta", medium: "", referrerHost: "", clickId: true, siteHosts: [] });
    assert.equal(meta.channel, "paid-search");
    assert.equal(meta.source, "meta");
    assert.equal(classifyAnalyticsChannel({ source: "", medium: "", referrerHost: "t.co", clickId: false, siteHosts: [] }).channel, "organic-social");
    assert.equal(classifyAnalyticsChannel({ source: "", medium: "", referrerHost: "market.co", clickId: false, siteHosts: [] }).channel, "referral");
    assert.equal(classifyAnalyticsChannel({ source: "", medium: "", referrerHost: "myx.com", clickId: false, siteHosts: [] }).channel, "referral");
    assert.equal(classifyAnalyticsChannel({ source: "", medium: "", referrerHost: "www.google.com", clickId: false, siteHosts: [] }).channel, "organic-search");
    assert.equal(classifyAnalyticsChannel({ source: "", medium: "", referrerHost: "google.co.uk", clickId: false, siteHosts: [] }).channel, "organic-search");
    assert.equal(classifyAnalyticsChannel({ source: "", medium: "", referrerHost: "www.google.com.co", clickId: false, siteHosts: [] }).channel, "organic-search");
    assert.equal(classifyAnalyticsChannel({ source: "", medium: "", referrerHost: "google.co.th", clickId: false, siteHosts: [] }).channel, "organic-search");
    assert.equal(classifyAnalyticsChannel({ source: "", medium: "", referrerHost: "google.evil.com", clickId: false, siteHosts: [] }).channel, "referral");
    assert.equal(classifyAnalyticsChannel({ source: "", medium: "", referrerHost: "google.com.evil.com", clickId: false, siteHosts: [] }).channel, "referral");
    assert.equal(classifyAnalyticsChannel({ source: "", medium: "", referrerHost: "google.com.evil", clickId: false, siteHosts: [] }).channel, "referral");
    assert.equal(classifyAnalyticsClient("Mozilla/5.0 (Linux; Android 12; SM-T870) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36").device, "tablet");
    assert.equal(classifyAnalyticsClient("Mozilla/5.0 (Linux; Android 12; Pixel 8) AppleWebKit/537.36 Chrome/120.0.0.0 Mobile Safari/537.36").device, "mobile");
    assert.equal(classifyAnalyticsClient("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36 Edg/120.0.0.0").browser, "edge");
    assert.equal(classifyAnalyticsClient("Mozilla/5.0 (Linux; Android 10; Pixel) AppleWebKit/537.36 Chrome/120.0.0.0 Mobile Safari/537.36 EdgA/120.0.0.0").browser, "edge");
    assert.equal(classifyAnalyticsClient("Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 EdgiOS/120.0.0.0 Version/16.0 Mobile/15E148 Safari/604.1").browser, "edge");
    assert.equal(classifyAnalyticsClient("Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 Version/16.0 Mobile/15E148 Safari/604.1").os, "ios");
    assert.equal(classifyAnalyticsClient("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36").os, "windows");
    assert.equal(classifyAnalyticsClient("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/16.0 Safari/605.1.15").os, "macos");
    assert.equal(classifyAnalyticsClient("Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36").os, "chromeos");
  });

  it("uses the real UTC interval on a daylight-saving day", () => {
    const spring = localDayUtcRange("2026-03-08", "America/New_York");
    const autumn = localDayUtcRange("2026-11-01", "America/New_York");
    assert.equal(spring.end.getTime() - spring.start.getTime(), 23 * 60 * 60 * 1000);
    assert.equal(autumn.end.getTime() - autumn.start.getTime(), 25 * 60 * 60 * 1000);
    assert.equal(localDay(new Date("2026-10-21T02:00:00Z"), "America/New_York"), "2026-10-20");
    assert.equal(analyticsDayNumber(localDay(new Date("2026-10-21T02:00:00Z"), "America/New_York")), 20261020);
    assert.equal(localDay(new Date("2026-10-21T04:00:00Z"), "America/New_York"), "2026-10-21");
    assert.equal(analyticsDayNumber(localDay(new Date("2026-10-21T04:00:00Z"), "America/New_York")), 20261021);
    assert.equal(localHour(new Date("2026-10-21T02:00:00Z"), "America/New_York"), 22);
    assert.equal(localHour(new Date("2026-10-21T04:00:00Z"), "America/New_York"), 0);
    assert.equal(localHour(new Date("2026-11-01T05:30:00Z"), "America/New_York"), 1);
    assert.equal(localHour(new Date("2026-11-01T06:30:00Z"), "America/New_York"), 1);
  });

  it("uses the largest layout-shift window instead of adding unrelated shifts", () => {
    const first = recordLayoutShift(undefined, 0, 0.125);
    const same = recordLayoutShift(first, 500, 0.125);
    const later = recordLayoutShift(same, 1_500, 0.125);
    assert.equal(later.maximum, 0.25);
    assert.equal(later.total, 0.125);
    const full = { first: 0, last: 4_500, total: 0.5, maximum: 0.5 };
    assert.deepEqual(recordLayoutShift(full, 5_000, 0.125), {
      first: 5_000, last: 5_000, total: 0.125, maximum: 0.5,
    });
  });

  it("starts a reporting day at the first valid instant when local midnight is skipped", () => {
    const range = localDayUtcRange("2018-11-04", "America/Sao_Paulo");
    assert.equal(range.start.toISOString(), "2018-11-04T03:00:00.000Z");
    assert.equal(range.end.toISOString(), "2018-11-05T02:00:00.000Z");
    const skipped = localDayUtcRange("2011-12-30", "Pacific/Apia");
    assert.equal(skipped.start.toISOString(), "2011-12-30T10:00:00.000Z");
    assert.equal(skipped.start.getTime(), skipped.end.getTime());
  });

  it("adds page views that fall in the same local hour when daylight saving ends", async () => {
    const opened = await openDatabase();
    const directory = await mkdtemp(join(tmpdir(), "sitenera-analytics-dst-hour-"));
    const telemetry = await openDuckDBTelemetry(join(directory, "telemetry.duckdb"));
    try {
      const zone = "America/New_York";
      const site = await createCmsSiteService(opened.database).create(siteInput("dst-hour.example"));
      await writeAnalyticsSettings(opened.database, { siteId: site.id, consent: "exempt", timezone: zone });
      const earlier = new Date("2026-11-01T05:30:00Z");
      const later = new Date("2026-11-01T06:30:00Z");
      const point = (at: Date, pageviewId: string) => {
        const day = localDay(at, zone);
        const written = traffic(site.id, at, "page_view", pageviewId, "/pricing", 1, day, at.getTime(), pageviewId);
        return { ...written, numbers: { ...written.numbers, hour: localHour(at, zone), day: analyticsDayNumber(day) } };
      };
      const firstView = point(earlier, "dst-early");
      await telemetry.write(siteTrafficDataset, [firstView, firstView, point(later, "dst-late")]);
      const report = await readAnalyticsOverview(opened.database, telemetry, { siteId: site.id, from: "2026-11-01", to: "2026-11-01" });
      assert.equal(report.totals.pageviews, 2);
      assert.equal(report.totals.sessions, 2);
      assert.equal(report.series[0]?.sessions, 2);
      assert.equal(report.hours.find((row) => row.key === "1")?.pageviews, 2);
      assert.equal(report.hours.find((row) => row.key === "2")?.pageviews, 0);
    } finally {
      await telemetry.close();
      await opened.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("retries a conflicting rollup write", async () => {
    let updates = 0;
    const database = {
      prepare(sql: string) {
        return {
          bind() {
            return this;
          },
          async run() {
            if (normalizedSql(sql).includes("update analytics_rollups")) {
              updates += 1;
              return { rowsWritten: updates === 1 ? 0 : 1 };
            }
            throw new DatabaseConstraintError("unique", "analytics_rollups");
          },
        };
      },
    } as unknown as Database;
    await saveAnalyticsRollup(database, { siteId: "site", timezone: "UTC" }, "day", "2020-01-01", "site", "", {
      pageviews: 3,
      sessions: 2,
      users: 2,
      usersAvailable: 1,
      engagedSessions: 1,
      newVisitors: 1,
      engagementMs: 10,
      sampled: 0,
      final: 1,
      totalsApplied: 1,
    });
    assert.equal(updates, 2);
    let settingsUpdates = 0;
    const settings = {
      prepare(sql: string) {
        return {
          bind() {
            return this;
          },
          async first() {
            return null;
          },
          async run() {
            if (normalizedSql(sql).includes("update analytics_settings")) {
              settingsUpdates += 1;
              return { rowsWritten: settingsUpdates === 1 ? 0 : 1 };
            }
            throw new DatabaseConstraintError("unique", "analytics_settings");
          },
        };
      },
    } as unknown as Database;
    await writeAnalyticsSettings(settings, { siteId: "00000000-0000-4000-8000-000000000001", consent: "required", timezone: "UTC" });
    assert.equal(settingsUpdates, 2);
  });

  it("filters site traffic by the owner id and keeps the query limit", async () => {
    const seen: { where?: { field: string; op: string; value: string | number }[]; limit?: number; groupBy?: readonly string[]; orderBy?: { alias: string; direction: string } }[] = [];
    const telemetry = {
      kind: "duckdb",
      accuracy: "exact",
      async query(_dataset: unknown, query: { where?: { field: string; op: string; value: string | number }[]; limit?: number; groupBy?: readonly string[]; orderBy?: { alias: string; direction: string } }) {
        seen.push(query);
        return {
          rows: [
            { day: 20260614, sessionStartDay: 0, pageviews: 1 },
            { day: "20260614", sessionStartDay: "2026-06-15", pageviews: 2 },
            { day: 2026061, sessionStartDay: 20260615.9, pageviews: 3 },
          ],
          sampled: false,
          accuracy: "exact" as const,
        };
      },
      async write() { return 0; },
      async maintain() { return { strategy: "application" as const, deleted: 0 }; },
      async deleteIndex() {},
      async close() {},
    } as unknown as TelemetryEngine;
    const result = await querySiteTraffic(telemetry, {
      siteId: "other",
      start: new Date("2026-06-14T00:00:00.900Z"),
      end: new Date("2026-06-15T00:00:00.900Z"),
      select: [{ aggregate: "count", alias: "points" }],
      extra: [{ field: "event", op: "eq", value: "page_view" }],
      groupBy: ["day"],
      orderBy: { alias: "pageviews", direction: "desc" },
      limit: 1000,
    });
    const site = seen[0]?.where?.find((filter) => filter.field === "siteId");
    const start = seen[0]?.where?.find((filter) => filter.op === "gte");
    const end = seen[0]?.where?.find((filter) => filter.op === "lt");
    assert.equal(site?.value, cmsSiteOwnerId);
    assert.notEqual(site?.value, "other");
    assert.equal(seen[0]?.limit, 1000);
    assert.deepEqual(seen[0]?.groupBy, ["day"]);
    assert.deepEqual(seen[0]?.orderBy, { alias: "pageviews", direction: "desc" });
    assert.equal(seen[0]?.where?.at(-1)?.field, "event");
    assert.equal(seen[0]?.where?.at(-1)?.value, "page_view");
    assert.equal(start?.value, "2026-06-14 00:00:00");
    assert.equal(end?.value, "2026-06-15 00:00:00");
    assert.equal(result.rows[0]?.day, "2026-06-14");
    assert.equal(result.rows[0]?.sessionStartDay, "");
    assert.equal(result.rows[1]?.day, "20260614");
    assert.equal(result.rows[1]?.sessionStartDay, "2026-06-15");
    assert.equal(result.rows[2]?.day, "");
    assert.equal(result.rows[2]?.sessionStartDay, "2026-06-15");
  });
});

describe("analytics collection and rollup", () => {
  it("drops hits without consent and does not count engagement as a pageview", async () => {
    const opened = await openDatabase();
    const points: TelemetryPoint[] = [];
    const cache = memoryCache();
    try {
      const site = await createCmsSiteService(opened.database).create(siteInput());
      const consent = createCmsConsentService(opened.database);
      const existingConsent = await consent.read(site.id);
      await consent.update(site.id, { ...(existingConsent?.revision ? { expectedRevision: existingConsent.revision } : {}), consent: siteInput().consent });
      await writeAnalyticsSettings(opened.database, { siteId: site.id, consent: "required", timezone: "UTC" });
      const ignored = await collectAnalyticsHit(opened.database, recordingTelemetry(points), cache, digest(), hit(site.id, { country: "DE" }));
      assert.equal(ignored.status, "ignored");
      const accepted = await collectAnalyticsHit(opened.database, recordingTelemetry(points), cache, digest(), hit(site.id, {
        consent: true,
        country: "DE",
        referrerHost: "www.example.com",
      }));
      assert.equal(accepted.status, "accepted");
      if (accepted.status === "accepted") assert.equal(accepted.channel, "direct");
      const engagement = await collectAnalyticsHit(opened.database, recordingTelemetry(points), cache, digest(), hit(site.id, {
        consent: true,
        engagementMs: 12_000,
        engaged: 1,
        nonce: "00000000-0000-4000-8000-000000000002",
      }));
      assert.equal(engagement.status, "accepted");
      if (engagement.status === "accepted") assert.equal(engagement.sessionStartDay, "");
      const secondPage = await collectAnalyticsHit(opened.database, recordingTelemetry(points), cache, digest(), hit(site.id, {
        consent: true,
        path: "/about",
        pageSequence: 2,
        engaged: 1,
        nonce: "00000000-0000-4000-8000-000000000003",
        pageviewId: "00000000-0000-4000-8000-000000000012",
      }));
      assert.equal(secondPage.status, "accepted");
      assert.equal(points.filter((point) => point.strings.event === "page_view").length, 2);
      assert.equal(points.filter((point) => point.strings.event === "engagement").length, 1);
      assert.equal(points.find((point) => point.strings.path === "/about")?.numbers.engaged, 1);
      assert.equal(points.find((point) => point.strings.path === "/about")?.numbers.sessionStartDay, 0);
      assert.match(analyticsDayText(points.find((point) => point.strings.event === "page_view")?.numbers.sessionStartDay), /^\d{4}-\d{2}-\d{2}$/);
      const echoed = await collectAnalyticsHit(opened.database, recordingTelemetry(points), cache, digest(), hit(site.id, {
        consent: true,
        path: "/echo",
        pageSequence: 3,
        sessionStartDay: "2020-01-02",
        nonce: "00000000-0000-4000-8000-000000000004",
        pageviewId: "00000000-0000-4000-8000-000000000013",
      }));
      assert.equal(echoed.status, "accepted");
      assert.equal(points.find((point) => point.strings.path === "/echo")?.numbers.sessionStartDay, 20200102);
      const carried = await collectAnalyticsHit(opened.database, recordingTelemetry(points), cache, digest(), hit(site.id, {
        consent: true,
        path: "/night",
        engagementMs: 1_000,
        engaged: 1,
        sessionStartDay: "2020-01-02",
        nonce: "00000000-0000-4000-8000-000000000005",
        pageviewId: "00000000-0000-4000-8000-000000000014",
      }));
      assert.equal(carried.status, "accepted");
      if (carried.status === "accepted") assert.equal(carried.sessionStartDay, "2020-01-02");
      assert.equal(points.find((point) => point.strings.path === "/night")?.numbers.sessionStartDay, 20200102);
      const longHost = `${"a".repeat(90)}.example.net`;
      const longReferrer = await collectAnalyticsHit(opened.database, recordingTelemetry(points), cache, digest(), hit(site.id, {
        consent: true,
        path: "/long",
        referrerHost: longHost,
        nonce: "00000000-0000-4000-8000-00000000001a",
        pageviewId: "00000000-0000-4000-8000-000000000019",
      }));
      assert.equal(longReferrer.status, "accepted");
      if (longReferrer.status === "accepted") assert.equal(longReferrer.source, longHost);
      const echoedHost = await collectAnalyticsHit(opened.database, recordingTelemetry(points), cache, digest(), hit(site.id, {
        consent: true,
        path: "/long-next",
        pageSequence: 2,
        source: longHost,
        nonce: "00000000-0000-4000-8000-00000000001b",
        pageviewId: "00000000-0000-4000-8000-00000000001c",
      }));
      assert.equal(echoedHost.status, "accepted");
      assert.equal(points.find((point) => point.strings.path === "/long")?.strings.source, longHost);
      assert.equal(points.find((point) => point.strings.path === "/long-next")?.strings.source, longHost);
      const hiddenCountry = await collectAnalyticsHit(opened.database, recordingTelemetry(points), cache, digest(), hit(site.id, {
        consent: true,
        path: "/tor",
        country: "T1",
        region: "CA",
        nonce: "00000000-0000-4000-8000-00000000001d",
        pageviewId: "00000000-0000-4000-8000-00000000001d",
      }));
      assert.equal(hiddenCountry.status, "accepted");
      assert.equal(points.find((point) => point.strings.path === "/tor")?.strings.country, "unknown");
      assert.equal(points.find((point) => point.strings.path === "/tor")?.strings.region, "unknown");
      const startedAt = Date.parse("2020-01-02T00:00:00Z");
      const engagedOnly = await collectAnalyticsHit(opened.database, recordingTelemetry(points), cache, digest(), hit(site.id, {
        consent: true,
        path: "/flag",
        pageSequence: 1,
        engaged: 1,
        sessionStartDay: "2020-01-02",
        sessionStartedAt: startedAt,
        nonce: "00000000-0000-4000-8000-000000000006",
        pageviewId: "00000000-0000-4000-8000-000000000015",
      }));
      assert.equal(engagedOnly.status, "accepted");
      if (engagedOnly.status === "accepted") {
        assert.equal(engagedOnly.sessionStartDay, "2020-01-02");
        assert.equal(engagedOnly.sessionStartedAt, startedAt);
      }
      assert.equal(points.find((point) => point.strings.path === "/flag")?.strings.event, "engagement");
      assert.equal(points.find((point) => point.strings.path === "/flag")?.numbers.sessionStartedAt, startedAt);
      const samePageClick = await collectAnalyticsHit(opened.database, recordingTelemetry(points), cache, digest(), hit(site.id, {
        consent: true,
        kind: "click",
        action: "pricing",
        source: "direct",
        medium: "none",
        channel: "direct",
        sessionStartDay: "2020-01-02",
        sessionStartedAt: startedAt,
        nonce: "00000000-0000-4000-8000-000000000008",
        pageviewId: "00000000-0000-4000-8000-000000000017",
      }));
      assert.equal(samePageClick.status, "accepted");
      if (samePageClick.status === "accepted") {
        assert.equal(samePageClick.channel, "direct");
        assert.equal(samePageClick.sessionStartDay, "2020-01-02");
        assert.equal(samePageClick.sessionStartedAt, startedAt);
      }
      const clickPoint = points.find((point) => point.strings.event === "click");
      assert.equal(clickPoint?.strings.channel, "direct");
      assert.equal(clickPoint?.numbers.sessionStartDay, 20200102);
      assert.equal(clickPoint?.numbers.sessionStartedAt, startedAt);
      const laterLeave = await collectAnalyticsHit(opened.database, recordingTelemetry(points), cache, digest(), hit(site.id, {
        consent: true,
        path: "/later",
        pageSequence: 2,
        engaged: 1,
        leave: true,
        nonce: "00000000-0000-4000-8000-000000000007",
        pageviewId: "00000000-0000-4000-8000-000000000016",
      }));
      assert.equal(laterLeave.status, "accepted");
      assert.equal(points.find((point) => point.strings.path === "/later")?.strings.event, "engagement");
    } finally {
      await opened.close();
    }
  });

  it("merges an empty locale into the existing unknown row when a day closes", async () => {
    const opened = await openDatabase();
    const directory = await mkdtemp(join(tmpdir(), "sitenera-analytics-locale-"));
    const telemetry = await openDuckDBTelemetry(join(directory, "telemetry.duckdb"));
    try {
      const site = await createCmsSiteService(opened.database).create(siteInput("locale.example"));
      await writeAnalyticsSettings(opened.database, { siteId: site.id, consent: "exempt", timezone: "UTC" });
      const blank = traffic(site.id, new Date("2026-06-14T01:00:00Z"), "page_view", "locale-blank", "/pricing", 1);
      const named = traffic(site.id, new Date("2026-06-14T02:00:00Z"), "page_view", "locale-named", "/about", 1);
      blank.strings = { ...blank.strings, locale: "" };
      named.strings = { ...named.strings, locale: "unknown" };
      await telemetry.write(siteTrafficDataset, [blank, named]);
      await closeAnalyticsPeriods(opened.database, telemetry, new Date("2026-06-15T12:00:00Z"));
      const locales = await opened.database.prepare(
        "select dimension_key, pageviews from analytics_rollups where grain = 'day' and dimension_type = 'locale' and period_start = '2026-06-14' order by dimension_key",
      ).all<{ dimension_key: string; pageviews: number }>();
      assert.deepEqual(locales.results.map((row) => [row.dimension_key, row.pageviews]), [["unknown", 2]]);
    } finally {
      await telemetry.close();
      await opened.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("marks a closed day sampled when an entry query is sampled", async () => {
    const opened = await openDatabase();
    try {
      const site = await createCmsSiteService(opened.database).create(siteInput("sampled.example"));
      await writeAnalyticsSettings(opened.database, { siteId: site.id, consent: "exempt", timezone: "UTC" });
      const telemetry: TelemetryEngine = {
        ...idleTelemetry(),
        async query(_dataset, query) {
          if (query.groupBy?.length) {
            return {
              rows: [{ entryId: "00000000-0000-4000-8000-000000000001", locale: "en", channel: "direct", pageviews: 3 }],
              sampled: true,
              accuracy: "estimated",
            };
          }
          return { rows: [{ pageviews: 3, users: 1, sessions: 1, newVisitors: 0, engagementMs: 0, engagedSessions: 0 }], sampled: false, accuracy: "exact" };
        },
      };
      await closeAnalyticsPeriods(opened.database, telemetry, new Date("2026-06-15T12:00:00Z"));
      const siteRow = await opened.database.prepare(
        "select sampled from analytics_rollups where grain = 'day' and dimension_type = 'site' and period_start = '2026-06-14'",
      ).first<{ sampled: number }>();
      const entry = await opened.database.prepare(
        "select sampled from analytics_rollups where grain = 'day' and dimension_type = 'entry' and period_start = '2026-06-14'",
      ).first<{ sampled: number }>();
      assert.equal(siteRow?.sampled, 1);
      assert.equal(entry?.sampled, 0);
      const report = await readAnalyticsOverview(opened.database, telemetry, { siteId: site.id, from: "2026-06-14", to: "2026-06-14" });
      assert.equal(report.scope, "rollup");
      assert.equal(report.sampled, true);
    } finally {
      await opened.close();
    }
  });

  it("keeps a stored entry id and folds a page without one into other", async () => {
    const opened = await openDatabase();
    const directory = await mkdtemp(join(tmpdir(), "sitenera-analytics-entry-"));
    const telemetry = await openDuckDBTelemetry(join(directory, "telemetry.duckdb"));
    try {
      const site = await createCmsSiteService(opened.database).create(siteInput("entry.example"));
      await writeAnalyticsSettings(opened.database, { siteId: site.id, consent: "exempt", timezone: "UTC" });
      const entryId = "00000000-0000-4000-8000-000000000001";
      const named = traffic(site.id, new Date("2026-06-14T01:00:00Z"), "page_view", "entry-named", "/pricing", 1);
      const blank = traffic(site.id, new Date("2026-06-14T02:00:00Z"), "page_view", "entry-blank", "/about", 1);
      named.strings = { ...named.strings, entryId };
      blank.strings = { ...blank.strings, entryId: "" };
      await telemetry.write(siteTrafficDataset, [named, blank]);
      await closeAnalyticsPeriods(opened.database, telemetry, new Date("2026-06-15T12:00:00Z"));
      const entries = await opened.database.prepare(
        "select dimension_key, pageviews from analytics_rollups where grain = 'day' and dimension_type = 'entry' and period_start = '2026-06-14' order by dimension_key",
      ).all<{ dimension_key: string; pageviews: number }>();
      assert.deepEqual(entries.results.map((row) => [row.dimension_key, row.pageviews]), [[entryId, 1], ["__other__", 1]]);
    } finally {
      await telemetry.close();
      await opened.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("folds the 101st entry into other when a day closes", async () => {
    const opened = await openDatabase();
    try {
      const site = await createCmsSiteService(opened.database).create(siteInput("entry-cap.example"));
      await writeAnalyticsSettings(opened.database, { siteId: site.id, consent: "exempt", timezone: "UTC" });
      const keptId = "00000000-0000-4000-8000-000000000000";
      const droppedId = "00000000-0000-4000-8000-000000000100";
      let entryLimit = 0;
      const telemetry: TelemetryEngine = {
        ...idleTelemetry(),
        async query(_dataset, query) {
          const group = query.groupBy?.[0];
          const closed = query.where?.some((filter) => filter.field === "timestamp" && filter.op === "gte" && String(filter.value).startsWith("2026-06-14"));
          if (group === "entryId") {
            entryLimit = query.limit ?? 0;
            if (!closed) return { rows: [], sampled: false, accuracy: "exact" };
            const rows = Array.from({ length: 101 }, (_, index) => ({
              entryId: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
              pageviews: 200 - index,
            }));
            return { rows: rows.slice(0, query.limit ?? rows.length), sampled: false, accuracy: "exact" };
          }
          if (group) return { rows: [], sampled: false, accuracy: "exact" };
          const pageviews = closed && query.select.some((item) => item.alias === "pageviews") ? 15_150 : 0;
          return { rows: [{ pageviews, users: 0, sessions: 0, newVisitors: 0, engagementMs: 0, engagedSessions: 0 }], sampled: false, accuracy: "exact" };
        },
      };
      await closeAnalyticsPeriods(opened.database, telemetry, new Date("2026-06-15T12:00:00Z"));
      const entries = await opened.database.prepare(
        "select dimension_key, pageviews from analytics_rollups where grain = 'day' and dimension_type = 'entry' and period_start = '2026-06-14'",
      ).all<{ dimension_key: string; pageviews: number }>();
      const named = entries.results.filter((row) => row.dimension_key !== "__other__");
      assert.equal(entryLimit, 1000);
      assert.equal(named.length, 100);
      assert.equal(named.some((row) => row.dimension_key === droppedId), false);
      assert.equal(named.find((row) => row.dimension_key === keptId)?.pageviews, 200);
      assert.equal(entries.results.find((row) => row.dimension_key === "__other__")?.pageviews, 100);
    } finally {
      await opened.close();
    }
  });

  it("keeps 100 named entries when the empty entry id is the largest group at close", async () => {
    const opened = await openDatabase();
    try {
      const site = await createCmsSiteService(opened.database).create(siteInput("entry-empty-cap.example"));
      await writeAnalyticsSettings(opened.database, { siteId: site.id, consent: "exempt", timezone: "UTC" });
      const smallestId = "00000000-0000-4000-8000-000000000099";
      const telemetry: TelemetryEngine = {
        ...idleTelemetry(),
        async query(_dataset, query) {
          const group = query.groupBy?.[0];
          const closed = query.where?.some((filter) => filter.field === "timestamp" && filter.op === "gte" && String(filter.value).startsWith("2026-06-14"));
          if (group === "entryId") {
            if (!closed) return { rows: [], sampled: false, accuracy: "exact" };
            const named = Array.from({ length: 100 }, (_, index) => ({
              entryId: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
              pageviews: 100 - index,
            }));
            const rows = [{ entryId: "", pageviews: 10000 }, ...named];
            return { rows: rows.slice(0, query.limit ?? rows.length), sampled: false, accuracy: "exact" };
          }
          if (group) return { rows: [], sampled: false, accuracy: "exact" };
          const pageviews = closed && query.select.some((item) => item.alias === "pageviews") ? 15_050 : 0;
          return { rows: [{ pageviews, users: 0, sessions: 0, newVisitors: 0, engagementMs: 0, engagedSessions: 0 }], sampled: false, accuracy: "exact" };
        },
      };
      await closeAnalyticsPeriods(opened.database, telemetry, new Date("2026-06-15T12:00:00Z"));
      const entries = await opened.database.prepare(
        "select dimension_key, pageviews from analytics_rollups where grain = 'day' and dimension_type = 'entry' and period_start = '2026-06-14'",
      ).all<{ dimension_key: string; pageviews: number }>();
      const named = entries.results.filter((row) => row.dimension_key !== "__other__");
      assert.equal(named.length, 100);
      assert.equal(named.some((row) => row.dimension_key === ""), false);
      assert.equal(named.find((row) => row.dimension_key === smallestId)?.pageviews, 1);
      assert.equal(entries.results.find((row) => row.dimension_key === "__other__")?.pageviews, 10000);
    } finally {
      await opened.close();
    }
  });

  it("puts entry groups past the query limit into other when a day closes", async () => {
    const opened = await openDatabase();
    try {
      const site = await createCmsSiteService(opened.database).create(siteInput("entry-query-cap.example"));
      await writeAnalyticsSettings(opened.database, { siteId: site.id, consent: "exempt", timezone: "UTC" });
      const keptId = "00000000-0000-4000-8000-000000000099";
      const droppedId = "00000000-0000-4000-8000-000000000999";
      const telemetry: TelemetryEngine = {
        ...idleTelemetry(),
        async query(_dataset, query) {
          const group = query.groupBy?.[0];
          const closed = query.where?.some((filter) => filter.field === "timestamp" && filter.op === "gte" && String(filter.value).startsWith("2026-06-14"));
          if (group === "entryId") {
            if (!closed) return { rows: [], sampled: false, accuracy: "exact" };
            const rows = Array.from({ length: 1000 }, (_, index) => ({
              entryId: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
              pageviews: 1000 - index,
            }));
            return { rows: rows.slice(0, query.limit ?? rows.length), sampled: false, accuracy: "exact" };
          }
          if (group) return { rows: [], sampled: false, accuracy: "exact" };
          const pageviews = closed && query.select.some((item) => item.alias === "pageviews") ? 500_550 : 0;
          return { rows: [{ pageviews, users: 0, sessions: 0, newVisitors: 0, engagementMs: 0, engagedSessions: 0 }], sampled: false, accuracy: "exact" };
        },
      };
      await closeAnalyticsPeriods(opened.database, telemetry, new Date("2026-06-15T12:00:00Z"));
      const entries = await opened.database.prepare(
        "select dimension_key, pageviews from analytics_rollups where grain = 'day' and dimension_type = 'entry' and period_start = '2026-06-14'",
      ).all<{ dimension_key: string; pageviews: number }>();
      const named = entries.results.filter((row) => row.dimension_key !== "__other__");
      const other = entries.results.find((row) => row.dimension_key === "__other__")?.pageviews ?? 0;
      assert.equal(named.length, 100);
      assert.equal(named.find((row) => row.dimension_key === keptId)?.pageviews, 901);
      assert.equal(named.some((row) => row.dimension_key === droppedId), false);
      assert.equal(other, 405_500);
      assert.equal(named.reduce((sum, row) => sum + row.pageviews, 0) + other, 500_550);
    } finally {
      await opened.close();
    }
  });

  it("leaves the day open when the entry total query fails after site metrics succeed", async () => {
    const opened = await openDatabase();
    try {
      const site = await createCmsSiteService(opened.database).create(siteInput("entry-total-failed.example"));
      await writeAnalyticsSettings(opened.database, { siteId: site.id, consent: "exempt", timezone: "UTC" });
      const entryId = "00000000-0000-4000-8000-000000000001";
      await insertRollup(opened.database, site.id, "day", "2026-06-14", 6, 1, { final: 0, totalsApplied: 0 });
      await insertRollup(opened.database, site.id, "day", "2026-06-14", 9, 0, { dimension: "entry", key: entryId });
      const telemetry: TelemetryEngine = {
        ...idleTelemetry(),
        async query(_dataset, query) {
          if (query.groupBy?.[0] === "entryId") {
            return { rows: [{ entryId, pageviews: 4 }], sampled: false, accuracy: "exact" };
          }
          if (query.groupBy?.length) return { rows: [], sampled: false, accuracy: "exact" };
          const entryTotal = query.select.length === 1 && query.select[0]?.alias === "pageviews" && query.select[0]?.field === "pageviewId";
          if (entryTotal) return { rows: [], sampled: false, accuracy: "exact", unavailable: "Telemetry query failed" };
          return { rows: [{ pageviews: 4, users: 2, sessions: 1, newVisitors: 1, engagementMs: 10, engagedSessions: 1 }], sampled: false, accuracy: "exact" };
        },
      };
      await closeAnalyticsPeriods(opened.database, telemetry, new Date("2026-06-16T12:00:00Z"));
      const siteRow = await opened.database.prepare(
        "select pageviews, final, totals_applied from analytics_rollups where grain = 'day' and dimension_type = 'site' and period_start = '2026-06-14'",
      ).first<{ pageviews: number; final: number; totals_applied: number }>();
      const entry = await opened.database.prepare(
        "select pageviews from analytics_rollups where grain = 'day' and dimension_type = 'entry' and period_start = '2026-06-14'",
      ).first<{ pageviews: number }>();
      assert.equal(siteRow?.pageviews, 6);
      assert.equal(siteRow?.final, 0);
      assert.equal(siteRow?.totals_applied, 0);
      assert.equal(entry?.pageviews, 9);
    } finally {
      await opened.close();
    }
  });

  it("closes an older day when a newer entry total query fails", async () => {
    const opened = await openDatabase();
    try {
      const site = await createCmsSiteService(opened.database).create(siteInput("entry-total-continues.example"));
      await writeAnalyticsSettings(opened.database, { siteId: site.id, consent: "exempt", timezone: "UTC" });
      const entryId = "00000000-0000-4000-8000-0000000000c4";
      let maintained = 0;
      const telemetry: TelemetryEngine = {
        ...idleTelemetry(),
        async maintain() {
          maintained += 1;
          return { strategy: "application", deleted: 0 };
        },
        async query(_dataset, query) {
          const start = query.where?.find((item) => item.field === "timestamp" && item.op === "gte");
          const day = typeof start?.value === "string" ? start.value.slice(0, 10) : "";
          const entryTotal = !query.groupBy?.length && query.select.length === 1 && query.select[0]?.alias === "pageviews" && query.select[0]?.field === "pageviewId";
          if (day === "2026-06-15" && entryTotal) {
            return { rows: [], sampled: false, accuracy: "exact", unavailable: "Telemetry query failed" };
          }
          if (query.groupBy?.[0] === "entryId") return { rows: [{ entryId, pageviews: 4 }], sampled: false, accuracy: "exact" };
          if (query.groupBy?.[0] === "locale") return { rows: [{ locale: "en", pageviews: 4 }], sampled: false, accuracy: "exact" };
          if (query.groupBy?.[0] === "channel") return { rows: [{ channel: "direct", pageviews: 4 }], sampled: false, accuracy: "exact" };
          return { rows: [{ pageviews: 4, users: 2, sessions: 1, newVisitors: 1, engagementMs: 0, engagedSessions: 0 }], sampled: false, accuracy: "exact" };
        },
      };
      await closeAnalyticsPeriods(opened.database, telemetry, new Date("2026-06-16T12:00:00Z"));
      const skipped = await opened.database.prepare(
        "select count(*) as rows from analytics_rollups where period_start = '2026-06-15'",
      ).first<{ rows: number }>();
      const older = await opened.database.prepare(
        "select pageviews, final, totals_applied from analytics_rollups where grain = 'day' and dimension_type = 'site' and period_start = '2026-06-14'",
      ).first<{ pageviews: number; final: number; totals_applied: number }>();
      const entry = await opened.database.prepare(
        "select dimension_key, pageviews from analytics_rollups where grain = 'day' and dimension_type = 'entry' and period_start = '2026-06-14'",
      ).all<{ dimension_key: string; pageviews: number }>();
      assert.equal(Number(skipped?.rows ?? 0), 0);
      assert.equal(older?.pageviews, 4);
      assert.equal(older?.final, 1);
      assert.equal(older?.totals_applied, 1);
      assert.deepEqual(entry.results.map((row) => [row.dimension_key, row.pageviews]), [[entryId, 4]]);
      assert.equal(maintained, 1);
    } finally {
      await opened.close();
    }
  });

  it("folds the 21st language and channel into other when a day closes", async () => {
    const opened = await openDatabase();
    try {
      const site = await createCmsSiteService(opened.database).create(siteInput("locale-cap.example"));
      await writeAnalyticsSettings(opened.database, { siteId: site.id, consent: "exempt", timezone: "UTC" });
      const telemetry: TelemetryEngine = {
        ...idleTelemetry(),
        async query(_dataset, query) {
          const group = query.groupBy?.[0];
          const closed = query.where?.some((filter) => filter.field === "timestamp" && filter.op === "gte" && String(filter.value).startsWith("2026-06-14"));
          if (!closed) {
            if (group) return { rows: [], sampled: false, accuracy: "exact" };
            return { rows: [{ pageviews: 0, users: 0, sessions: 0, newVisitors: 0, engagementMs: 0, engagedSessions: 0 }], sampled: false, accuracy: "exact" };
          }
          if (group === "entryId") {
            return { rows: [{ entryId: "00000000-0000-4000-8000-000000000001", pageviews: 231 }], sampled: false, accuracy: "exact" };
          }
          if (group === "locale" || group === "channel") {
            const prefix = group === "locale" ? "l" : "c";
            const rows = Array.from({ length: 21 }, (_, index) => ({
              [group]: `${prefix}${String(index).padStart(2, "0")}`,
              pageviews: 21 - index,
            }));
            return { rows: rows.slice(0, query.limit ?? rows.length), sampled: false, accuracy: "exact" };
          }
          if (group) return { rows: [], sampled: false, accuracy: "exact" };
          const pageviews = query.select.some((item) => item.alias === "pageviews") ? 231 : 0;
          return { rows: [{ pageviews, users: 0, sessions: 0, newVisitors: 0, engagementMs: 0, engagedSessions: 0 }], sampled: false, accuracy: "exact" };
        },
      };
      await closeAnalyticsPeriods(opened.database, telemetry, new Date("2026-06-15T12:00:00Z"));
      const read = (type: string) => opened.database.prepare(
        "select dimension_key, pageviews from analytics_rollups where grain = 'day' and dimension_type = ? and period_start = '2026-06-14'",
      ).bind(type).all<{ dimension_key: string; pageviews: number }>();
      const locales = await read("locale");
      const channels = await read("channel");
      const namedLocales = locales.results.filter((row) => row.dimension_key !== "__other__");
      const namedChannels = channels.results.filter((row) => row.dimension_key !== "__other__");
      assert.equal(namedLocales.length, 20);
      assert.equal(namedChannels.length, 20);
      assert.equal(namedLocales.some((row) => row.dimension_key === "l20"), false);
      assert.equal(namedChannels.some((row) => row.dimension_key === "c20"), false);
      assert.equal(namedLocales.find((row) => row.dimension_key === "l00")?.pageviews, 21);
      assert.equal(namedChannels.find((row) => row.dimension_key === "c19")?.pageviews, 2);
      assert.equal(locales.results.find((row) => row.dimension_key === "__other__")?.pageviews, 1);
      assert.equal(channels.results.find((row) => row.dimension_key === "__other__")?.pageviews, 1);
    } finally {
      await opened.close();
    }
  });

  it("counts a blank locale as unknown and keeps it inside the 20 language rows", async () => {
    const opened = await openDatabase();
    try {
      const site = await createCmsSiteService(opened.database).create(siteInput("locale-unknown-cap.example"));
      await writeAnalyticsSettings(opened.database, { siteId: site.id, consent: "exempt", timezone: "UTC" });
      const telemetry: TelemetryEngine = {
        ...idleTelemetry(),
        async query(_dataset, query) {
          const group = query.groupBy?.[0];
          const closed = query.where?.some((filter) => filter.field === "timestamp" && filter.op === "gte" && String(filter.value).startsWith("2026-06-14"));
          if (!closed) {
            if (group) return { rows: [], sampled: false, accuracy: "exact" };
            return { rows: [{ pageviews: 0, users: 0, sessions: 0, newVisitors: 0, engagementMs: 0, engagedSessions: 0 }], sampled: false, accuracy: "exact" };
          }
          if (group === "locale") {
            const named = Array.from({ length: 20 }, (_, index) => ({ locale: `l${String(index).padStart(2, "0")}`, pageviews: 20 - index }));
            const rows = [{ locale: "", pageviews: 600 }, { locale: "unknown", pageviews: 400 }, ...named];
            return { rows: rows.slice(0, query.limit ?? rows.length), sampled: false, accuracy: "exact" };
          }
          if (group === "entryId") {
            return { rows: [{ entryId: "00000000-0000-4000-8000-000000000001", pageviews: 1210 }], sampled: false, accuracy: "exact" };
          }
          if (group === "channel") {
            return { rows: [{ channel: "direct", pageviews: 1210 }], sampled: false, accuracy: "exact" };
          }
          if (group) return { rows: [], sampled: false, accuracy: "exact" };
          const pageviews = query.select.some((item) => item.alias === "pageviews") ? 1210 : 0;
          return { rows: [{ pageviews, users: 0, sessions: 0, newVisitors: 0, engagementMs: 0, engagedSessions: 0 }], sampled: false, accuracy: "exact" };
        },
      };
      await closeAnalyticsPeriods(opened.database, telemetry, new Date("2026-06-15T12:00:00Z"));
      const locales = await opened.database.prepare(
        "select dimension_key, pageviews from analytics_rollups where grain = 'day' and dimension_type = 'locale' and period_start = '2026-06-14'",
      ).all<{ dimension_key: string; pageviews: number }>();
      const named = locales.results.filter((row) => row.dimension_key !== "__other__");
      assert.equal(named.length, 20);
      assert.equal(named.some((row) => row.dimension_key === ""), false);
      assert.equal(named.find((row) => row.dimension_key === "unknown")?.pageviews, 1000);
      assert.equal(named.find((row) => row.dimension_key === "l18")?.pageviews, 2);
      assert.equal(named.some((row) => row.dimension_key === "l19"), false);
      assert.equal(locales.results.find((row) => row.dimension_key === "__other__")?.pageviews, 1);
    } finally {
      await opened.close();
    }
  });

  it("keeps a split retention day out of the live telemetry window", async () => {
    const opened = await openDatabase();
    try {
      const site = await createCmsSiteService(opened.database).create(siteInput("window.example"));
      await writeAnalyticsSettings(opened.database, { siteId: site.id, consent: "exempt", timezone: "UTC" });
      const now = new Date();
      const partial = localDay(new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000), "UTC");
      const retained = firstRetainedLocalDay(now, "UTC");
      const edge = await readAnalyticsOverview(opened.database, idleTelemetry(), { siteId: site.id, from: partial, to: partial });
      const live = await readAnalyticsOverview(opened.database, idleTelemetry(), { siteId: site.id, from: retained, to: retained });
      assert.equal(edge.scope, partial < retained ? "rollup" : "telemetry");
      assert.equal(live.scope, "telemetry");
    } finally {
      await opened.close();
    }
  });

  it("settles an open site row on the split retention day without rewriting its pageviews", async () => {
    const opened = await openDatabase();
    const directory = await mkdtemp(join(tmpdir(), "sitenera-analytics-settle-"));
    const telemetry = await openDuckDBTelemetry(join(directory, "telemetry.duckdb"));
    try {
      const site = await createCmsSiteService(opened.database).create(siteInput("settle.example"));
      await writeAnalyticsSettings(opened.database, { siteId: site.id, consent: "exempt", timezone: "UTC" });
      await insertRollup(opened.database, site.id, "day", "2026-03-17", 4, 1, { final: 0, totalsApplied: 0 });
      await telemetry.write(siteTrafficDataset, [
        traffic(site.id, new Date("2026-03-17T13:00:00Z"), "page_view", "settle-late", "/pricing", 1),
      ]);
      await closeAnalyticsPeriods(opened.database, telemetry, new Date("2026-06-15T12:00:00Z"));
      const settled = await opened.database.prepare(
        "select pageviews, final, totals_applied from analytics_rollups where grain = 'day' and dimension_type = 'site' and period_start = '2026-03-17'",
      ).first<{ pageviews: number; final: number; totals_applied: number }>();
      const entries = await opened.database.prepare(
        "select count(*) as rows from analytics_rollups where grain = 'day' and dimension_type = 'entry' and period_start = '2026-03-17'",
      ).first<{ rows: number }>();
      assert.equal(settled?.pageviews, 4);
      assert.equal(settled?.final, 1);
      assert.equal(settled?.totals_applied, 1);
      assert.equal(Number(entries?.rows ?? 0), 0);
    } finally {
      await telemetry.close();
      await opened.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("does not close a local day whose start is already outside the 90-day retention", async () => {
    const opened = await openDatabase();
    const directory = await mkdtemp(join(tmpdir(), "sitenera-analytics-edge-"));
    const telemetry = await openDuckDBTelemetry(join(directory, "telemetry.duckdb"));
    try {
      const site = await createCmsSiteService(opened.database).create(siteInput("edge.example"));
      await writeAnalyticsSettings(opened.database, { siteId: site.id, consent: "exempt", timezone: "UTC" });
      const now = new Date("2026-06-15T12:00:00Z");
      await telemetry.write(siteTrafficDataset, [
        traffic(site.id, new Date("2026-03-17T01:00:00Z"), "page_view", "edge-partial", "/pricing", 1),
        traffic(site.id, new Date("2026-03-18T01:00:00Z"), "page_view", "edge-kept", "/pricing", 1),
      ]);
      await closeAnalyticsPeriods(opened.database, telemetry, now);
      const partial = await opened.database.prepare(
        "select final from analytics_rollups where grain = 'day' and dimension_type = 'site' and period_start = '2026-03-17'",
      ).first<{ final: number }>();
      const kept = await opened.database.prepare(
        "select pageviews, final from analytics_rollups where grain = 'day' and dimension_type = 'site' and period_start = '2026-03-18'",
      ).first<{ pageviews: number; final: number }>();
      assert.equal(partial, null);
      assert.equal(kept?.pageviews, 1);
      assert.equal(kept?.final, 1);
    } finally {
      await telemetry.close();
      await opened.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("applies a closed day once and then deletes expired points", async () => {
    const opened = await openDatabase();
    const directory = await mkdtemp(join(tmpdir(), "sitenera-analytics-duck-"));
    const telemetry = await openDuckDBTelemetry(join(directory, "telemetry.duckdb"));
    try {
      const site = await createCmsSiteService(opened.database).create(siteInput("rollup.example"));
      await writeAnalyticsSettings(opened.database, { siteId: site.id, consent: "exempt", timezone: "UTC" });
      const now = new Date("2026-06-15T12:00:00Z");
      await telemetry.write(siteTrafficDataset, [
        traffic(site.id, new Date("2026-06-14T01:00:00Z"), "page_view", "view-1", "/pricing", 1),
        traffic(site.id, new Date("2026-06-14T01:05:00Z"), "engagement", "view-1", "/pricing", 1),
        traffic(site.id, new Date("2026-06-14T02:00:00Z"), "page_view", "view-2", "/about", 2),
        traffic(site.id, new Date("2026-01-01T00:00:00Z"), "page_view", "old", "/old", 1),
      ]);
      await closeAnalyticsPeriods(opened.database, telemetry, now);
      const day = await opened.database.prepare(
        "select pageviews, sessions, final, totals_applied from analytics_rollups where grain = 'day' and dimension_type = 'site' and period_start = '2026-06-14'",
      ).first<{ pageviews: number; sessions: number; final: number; totals_applied: number }>();
      assert.equal(day?.pageviews, 2);
      assert.equal(day?.sessions, 1);
      assert.equal(day?.final, 1);
      assert.equal(day?.totals_applied, 1);
      const pages = await opened.database.prepare(
        "select dimension_key, pageviews from analytics_rollups where grain = 'day' and dimension_type = 'entry' and period_start = '2026-06-14' order by dimension_key",
      ).all<{ dimension_key: string; pageviews: number }>();
      assert.deepEqual(pages.results.map((row) => [row.dimension_key, row.pageviews]), [["__other__", 2]]);
      await closeAnalyticsPeriods(opened.database, telemetry, now);
      const pagesAgain = await opened.database.prepare(
        "select sum(pageviews) as pageviews from analytics_rollups where grain = 'day' and dimension_type = 'entry' and period_start = '2026-06-14'",
      ).first<{ pageviews: number }>();
      assert.equal(pagesAgain?.pageviews, 2);
      const month = await opened.database.prepare(
        "select pageviews from analytics_rollups where grain = 'month' and dimension_type = 'site'",
      ).first<{ pageviews: number }>();
      assert.equal(month, null);
      const remaining = await telemetry.query(siteTrafficDataset, {
        select: [{ aggregate: "count", alias: "points" }],
        where: [{ field: "siteId", op: "eq", value: site.id }, { field: "timestamp", op: "lt", value: "2026-02-01 00:00:00" }],
      });
      assert.equal(remaining.rows[0]?.points, 0);
      await opened.database.prepare("delete from analytics_rollups").run();
      const paused = site;
      await writeAnalyticsSettings(opened.database, { siteId: paused.id, consent: "exempt", timezone: "UTC" });
      await telemetry.write(siteTrafficDataset, [
        traffic(paused.id, new Date("2026-06-14T03:00:00Z"), "page_view", "paused-view", "/pricing", 1),
      ]);
      await opened.database.prepare("delete from analytics_rollups").run();
      const night = site;
      await writeAnalyticsSettings(opened.database, { siteId: night.id, consent: "exempt", timezone: "UTC" });
      const nightAgain = withFlags(traffic(night.id, new Date("2026-06-14T23:55:00Z"), "page_view", "night-again", "/about", 2, "2026-06-14", Date.parse("2026-06-14T23:50:00Z")), { engaged: 1, newVisitor: 1 });
      await telemetry.write(siteTrafficDataset, [
        traffic(night.id, new Date("2026-06-14T23:50:00Z"), "page_view", "night-view", "/pricing", 1),
        traffic(night.id, new Date("2026-06-15T00:10:00Z"), "engagement", "night-view", "/pricing", 1, "2026-06-14", Date.parse("2026-06-14T23:50:00Z")),
        nightAgain,
      ]);
      await closeAnalyticsPeriods(opened.database, telemetry, new Date("2026-06-16T12:00:00Z"));
      const started = await rollupRow(opened.database, night.id, "2026-06-14");
      const nextDay = await rollupRow(opened.database, night.id, "2026-06-15");
      assert.equal(started?.engaged_sessions, 1);
      assert.equal(started?.new_visitors, 1);
      assert.equal(started?.engagement_ms, 1000);
      assert.equal(nextDay?.engaged_sessions, 0);
      assert.equal(nextDay?.engagement_ms, 1000);
      const pausedDay = await opened.database.prepare(
        "select pageviews, final, totals_applied from analytics_rollups where grain = 'day' and dimension_type = 'site' and period_start = '2026-06-14'",
      ).first<{ pageviews: number; final: number; totals_applied: number }>();
      assert.equal(pausedDay?.pageviews, 5);
      assert.equal(pausedDay?.final, 1);
      assert.equal(pausedDay?.totals_applied, 1);
      assert.equal((await rollupRow(opened.database, paused.id, "2026-06-15"))?.engagement_ms, 1000);
      await insertRollup(opened.database, paused.id, "day", "2026-06-14", 8, 0, { timezone: "America/New_York", final: 0, totalsApplied: 0 });
      await insertRollup(opened.database, paused.id, "day", "2020-01-01", 3, 0, { final: 0, totalsApplied: 0 });
      await insertRollup(opened.database, paused.id, "day", "2026-06-16", 4, 0, { final: 0, totalsApplied: 0 });
      await insertRollup(opened.database, paused.id, "month", "2026-05", 11, 2, { final: 0, totalsApplied: 0 });
      await closeAnalyticsPeriods(opened.database, telemetry, new Date("2026-06-16T12:00:00Z"));
      const abandoned = await opened.database.prepare(
        "select pageviews, final, totals_applied from analytics_rollups where grain = 'day' and period_start = '2026-06-14' and timezone = 'America/New_York'",
      ).first<{ pageviews: number; final: number; totals_applied: number }>();
      const expired = await opened.database.prepare(
        "select pageviews, final, totals_applied from analytics_rollups where grain = 'day' and period_start = '2020-01-01'",
      ).first<{ pageviews: number; final: number; totals_applied: number }>();
      const openToday = await opened.database.prepare(
        "select pageviews, final, totals_applied from analytics_rollups where grain = 'day' and period_start = '2026-06-16' and timezone = 'UTC'",
      ).first<{ pageviews: number; final: number; totals_applied: number }>();
      assert.equal(abandoned?.pageviews, 8);
      assert.equal(abandoned?.final, 1);
      assert.equal(abandoned?.totals_applied, 1);
      assert.equal(expired?.pageviews, 3);
      assert.equal(expired?.final, 1);
      assert.equal(expired?.totals_applied, 1);
      assert.equal(openToday?.pageviews, 0);
      assert.equal(openToday?.final, 0);
      assert.equal(openToday?.totals_applied, 0);
      const closedMonth = await opened.database.prepare(
        "select pageviews from analytics_rollups where grain = 'month' and period_start = '2026-05'",
      ).first<{ pageviews: number }>();
      assert.equal(closedMonth, null);
      const pausedPages = await opened.database.prepare(
        "select sum(pageviews) as pageviews from analytics_rollups where grain = 'total'",
      ).first<{ pageviews: number }>();
      assert.equal(pausedPages?.pageviews ?? null, null);
    } finally {
      await telemetry.close();
      await opened.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("adds closed days and explains an unavailable query", async () => {
    const opened = await openDatabase();
    try {
      const site = await createCmsSiteService(opened.database).create(siteInput("overview.example"));
      await writeAnalyticsSettings(opened.database, { siteId: site.id, consent: "exempt", timezone: "UTC" });
      await insertRollup(opened.database, site.id, "day", "2020-01-01", 4, 5);
      await insertRollup(opened.database, site.id, "day", "2020-01-02", 6, 7);
      await insertRollup(opened.database, site.id, "month", "2020-01", 3, 9);
      const month = await readAnalyticsOverview(opened.database, idleTelemetry(), { siteId: site.id, from: "2020-01-01", to: "2020-01-31" });
      assert.equal(month.totals.pageviews, 10);
      const missing = await readAnalyticsOverview(opened.database, idleTelemetry(), { siteId: site.id, from: "2001-01-01", to: "2001-01-01" });
      assert.equal(missing.trafficAvailable, false);
      assert.equal(missing.dailyTrafficAvailable, false);
      assert.equal(missing.totals.engagedSessions, null);
      assert.equal(missing.totals.engagementMs, null);
      assert.equal(month.hours.length, 0);
      assert.equal(month.screens.length, 0);
      assert.equal(month.pageEngagement.length, 0);
      assert.match(month.note ?? "", /Screen width/);
      assert.match(month.note ?? "", /time on each page/);
      assert.equal(month.totals.users, null);
      assert.equal(month.usersAvailable, false);
      assert.equal(month.quality.returningVisitors, null);
      assert.equal(month.series.find((row) => row.day === "2020-01-01")?.users, 5);
      assert.equal(month.series.find((row) => row.day === "2020-01-02")?.users, 7);
      assert.equal(month.series.find((row) => row.day === "2020-01-03")?.pageviews, 0);
      assert.equal(month.series.find((row) => row.day === "2020-01-03")?.users, null);
      await insertRollup(opened.database, site.id, "day", "2019-01-05", 20, 1);
      await insertRollup(opened.database, site.id, "day", "2019-06-02", 8, 1);
      await insertRollup(opened.database, site.id, "day", "2019-12-15", 4, 50);
      const year = await readAnalyticsOverview(opened.database, idleTelemetry(), { siteId: site.id, from: "2019-01-01", to: "2019-12-31" });
      assert.equal(year.totals.pageviews, 32);
      assert.equal(year.series.find((row) => row.day === "2019-01-05")?.pageviews, 20);
      assert.equal(year.series.find((row) => row.day === "2019-06-02")?.pageviews, 8);
      assert.equal(year.totals.users, null);
      assert.equal(year.usersAvailable, false);
      const unavailable = await readAnalyticsOverview(opened.database, unavailableTelemetry(), { siteId: site.id, from: "2026-10-20", to: "2026-10-21" });
      assert.equal(unavailable.totals.pageviews, 0);
      assert.equal(unavailable.totals.users, null);
      assert.match(unavailable.note ?? "", /not configured/);
      const partial = await readAnalyticsOverview(opened.database, breakdownFailureTelemetry(), { siteId: site.id, from: "2026-10-20", to: "2026-10-21" });
      assert.equal(partial.totals.pageviews, 4);
      assert.equal(partial.totals.users, 2);
      assert.equal(partial.pages.length, 0);
      assert.match(partial.note ?? "", /failed/);
      const today = new Date().toISOString().slice(0, 10);
      const dailyFallback = await readAnalyticsOverview(opened.database, {
        ...idleTelemetry(),
        async query(_dataset, query) {
          if (query.groupByDay) {
            return { rows: [{ calendarDay: today, pageviews: 4, sessions: 2 }], sampled: false, accuracy: "exact" };
          }
          if (!query.groupBy?.length && query.select.some(item => item.alias === "pageviews")) {
            return { rows: [], sampled: false, accuracy: "exact", unavailable: "Aggregate traffic unavailable" };
          }
          return { rows: [], sampled: false, accuracy: "exact" };
        },
      }, { siteId: site.id, from: today, to: today });
      assert.equal(dailyFallback.trafficAvailable, true);
      assert.equal(dailyFallback.totals.pageviews, 4);
      const fragile = site;
      await writeAnalyticsSettings(opened.database, { siteId: fragile.id, consent: "exempt", timezone: "UTC" });
      await insertRollup(opened.database, fragile.id, "day", "2026-06-14", 6, 1, { final: 0, totalsApplied: 0 });
      await closeAnalyticsPeriods(opened.database, unavailableTelemetry(), new Date("2026-06-16T12:00:00Z"));
      const kept = await opened.database.prepare(
        "select pageviews, final, totals_applied from analytics_rollups where period_start = '2026-06-14'",
      ).first<{ pageviews: number; final: number; totals_applied: number }>();
      assert.equal(kept?.pageviews, 6);
      assert.equal(kept?.final, 0);
      assert.equal(kept?.totals_applied, 0);
      const invented = await opened.database.prepare(
        "select count(*) as rows from analytics_rollups where period_start = '2026-06-15'",
      ).first<{ rows: number }>();
      assert.equal(Number(invented?.rows ?? 0), 0);
      await insertRollup(opened.database, site.id, "day", "2019-02-10", 3, 1);
      const span = localDaySpan("2018-01-01", "2019-02-10");
      const long = await readAnalyticsOverview(opened.database, idleTelemetry(), { siteId: site.id, from: "2018-01-01", to: "2019-02-10" });
      assert.ok(span > 400);
      assert.equal(long.series.length, span);
      assert.equal(long.series.at(-1)?.day, "2019-02-10");
      assert.equal(long.series.at(-1)?.pageviews, 3);
      await insertRollup(opened.database, site.id, "day", "2020-03-01", 4, 1);
      await insertRollup(opened.database, site.id, "day", "2020-03-01", 9, 1, { timezone: "America/New_York" });
      await insertRollup(opened.database, site.id, "day", "2020-03-02", 2, 1, { timezone: "America/New_York" });
      await insertRollup(opened.database, site.id, "day", "2020-03-01", 4, 0, { dimension: "entry", key: "/pricing" });
      await insertRollup(opened.database, site.id, "day", "2020-03-01", 9, 0, { timezone: "America/New_York", dimension: "entry", key: "/pricing" });
      const zoned = await readAnalyticsOverview(opened.database, idleTelemetry(), { siteId: site.id, from: "2020-03-01", to: "2020-03-02" });
      assert.equal(zoned.totals.pageviews, 6);
      assert.equal(zoned.series.find((row) => row.day === "2020-03-01")?.pageviews, 4);
      assert.equal(zoned.series.find((row) => row.day === "2020-03-02")?.pageviews, 2);
      assert.deepEqual(zoned.pages, [{ key: "/pricing", pageviews: 4 }]);
      await insertRollup(opened.database, site.id, "day", "2020-03-03", 3, 1, { timezone: "Asia/Tokyo", updatedAt: "2020-01-01T00:00:00.000Z" });
      await insertRollup(opened.database, site.id, "day", "2020-03-03", 8, 1, { timezone: "America/New_York", updatedAt: "2020-03-01T00:00:00.000Z" });
      await insertRollup(opened.database, site.id, "day", "2020-03-03", 1, 0, { timezone: "Asia/Tokyo", dimension: "entry", key: "/tokyo", updatedAt: "2020-01-01T00:00:00.000Z" });
      await insertRollup(opened.database, site.id, "day", "2020-03-03", 5, 0, { timezone: "America/New_York", dimension: "entry", key: "/newer", updatedAt: "2020-03-01T00:00:00.000Z" });
      const newestZone = await readAnalyticsOverview(opened.database, idleTelemetry(), { siteId: site.id, from: "2020-03-03", to: "2020-03-03" });
      assert.equal(newestZone.totals.pageviews, 8);
      assert.deepEqual(newestZone.pages, [{ key: "/newer", pageviews: 5 }]);
      const tiedAt = "2020-03-04T00:00:00.000Z";
      await insertRollup(opened.database, site.id, "day", "2020-03-04", 2, 1, { timezone: "Asia/Tokyo", updatedAt: tiedAt });
      await insertRollup(opened.database, site.id, "day", "2020-03-04", 6, 1, { timezone: "America/New_York", updatedAt: tiedAt });
      await insertRollup(opened.database, site.id, "day", "2020-03-04", 2, 0, { timezone: "Asia/Tokyo", dimension: "entry", key: "/tokyo", updatedAt: tiedAt });
      await insertRollup(opened.database, site.id, "day", "2020-03-04", 6, 0, { timezone: "America/New_York", dimension: "entry", key: "/newer", updatedAt: tiedAt });
      const tiedZone = await readAnalyticsOverview(opened.database, idleTelemetry(), { siteId: site.id, from: "2020-03-04", to: "2020-03-04" });
      assert.equal(tiedZone.totals.pageviews, 6);
      assert.deepEqual(tiedZone.pages, [{ key: "/newer", pageviews: 6 }]);
      await insertRollup(opened.database, site.id, "day", "2020-03-05", 4, 0, { dimension: "locale", key: "en" });
      await insertRollup(opened.database, site.id, "day", "2020-03-05", 9, 0, { timezone: "America/New_York", dimension: "entry", key: "/kept" });
      const splitZone = await readAnalyticsOverview(opened.database, idleTelemetry(), { siteId: site.id, from: "2020-03-05", to: "2020-03-05" });
      assert.deepEqual(splitZone.pages, [{ key: "/kept", pageviews: 9 }]);
      assert.deepEqual(splitZone.locales, [{ key: "en", pageviews: 4 }]);
      for (let index = 0; index < 101; index += 1) {
        await insertRollup(opened.database, site.id, "day", "2020-04-01", index === 0 ? 1 : 10, 0, { dimension: "entry", key: `/e/${index}` });
      }
      await insertRollup(opened.database, site.id, "day", "2020-04-01", 7, 0, { dimension: "entry", key: "__other__" });
      const capped = await readAnalyticsOverview(opened.database, idleTelemetry(), { siteId: site.id, from: "2020-04-01", to: "2020-04-01" });
      assert.equal(capped.pages.length, 102);
      assert.equal(capped.pages.find((row) => row.key === "/e/0")?.pageviews, 1);
      assert.equal(capped.pages.at(-1)?.key, "__other__");
      assert.equal(capped.pages.at(-1)?.pageviews, 7);
    } finally {
      await opened.close();
    }
  });

  it("keeps a live session on its start day when engagement arrives after midnight", async () => {
    const opened = await openDatabase();
    const directory = await mkdtemp(join(tmpdir(), "sitenera-analytics-live-"));
    const telemetry = await openDuckDBTelemetry(join(directory, "telemetry.duckdb"));
    try {
      const site = await createCmsSiteService(opened.database).create(siteInput("live.example"));
      await writeAnalyticsSettings(opened.database, { siteId: site.id, consent: "exempt", timezone: "UTC" });
      await telemetry.write(siteTrafficDataset, [
        traffic(site.id, new Date("2026-10-20T23:50:00Z"), "page_view", "live-view", "/pricing", 1, "2026-10-20"),
        traffic(site.id, new Date("2026-10-21T00:10:00Z"), "engagement", "live-view", "/pricing", 1, "2026-10-20", Date.parse("2026-10-20T23:50:00Z")),
      ]);
      const started = await readAnalyticsOverview(opened.database, telemetry, { siteId: site.id, from: "2026-10-20", to: "2026-10-20" });
      assert.equal(started.totals.pageviews, 1);
      assert.equal(started.totals.sessions, 1);
      assert.equal(started.totals.engagedSessions, 1);
      assert.equal(started.totals.newVisitors, 1);
      assert.equal(started.totals.engagementMs, 0);
      assert.equal(started.series.find((row) => row.day === "2026-10-20")?.sessions, 1);
      assert.equal(started.pages[0]?.key, "/pricing");
      const next = await readAnalyticsOverview(opened.database, telemetry, { siteId: site.id, from: "2026-10-21", to: "2026-10-21" });
      assert.equal(next.totals.pageviews, 0);
      assert.equal(next.totals.sessions, 0);
      assert.equal(next.totals.engagedSessions, 0);
      assert.equal(next.totals.engagementMs, 1000);
      assert.equal(next.series.find((row) => row.day === "2026-10-21")?.pageviews, 0);
      await installResetFixture(opened.database);
      await discardCmsSite(opened.database, undefined, { async clear() {} } as never);
      const zoned = await createCmsSiteService(opened.database).create(siteInput("zoned.example"));
      await writeAnalyticsSettings(opened.database, { siteId: zoned.id, consent: "exempt", timezone: "America/New_York" });
      const startedAt = Date.parse("2026-10-21T02:00:00Z");
      await telemetry.write(siteTrafficDataset, [
        traffic(zoned.id, new Date(startedAt), "page_view", "zoned-view", "/pricing", 1, "2026-10-21", startedAt),
        traffic(zoned.id, new Date("2026-10-21T02:30:00Z"), "engagement", "zoned-view", "/pricing", 1, "2026-10-21", startedAt),
      ]);
      const evening = await readAnalyticsOverview(opened.database, telemetry, { siteId: zoned.id, from: "2026-10-20", to: "2026-10-20" });
      const morning = await readAnalyticsOverview(opened.database, telemetry, { siteId: zoned.id, from: "2026-10-21", to: "2026-10-21" });
      assert.equal(evening.totals.pageviews, 2);
      assert.equal(evening.series.find((row) => row.day === "2026-10-20")?.pageviews, 2);
      assert.equal(evening.series.find((row) => row.day === "2026-10-20")?.sessions, 2);
      assert.equal(evening.totals.engagedSessions, 1);
      assert.equal(morning.totals.pageviews, 0);
      assert.equal(morning.totals.engagedSessions, 0);
      assert.equal(morning.series.find((row) => row.day === "2026-10-21")?.pageviews, 0);
      const repeated = withFlags(traffic(site.id, new Date("2026-10-20T23:55:00Z"), "page_view", "live-page-2", "/docs", 2, "2026-10-20", Date.parse("2026-10-20T23:50:00Z")), { engaged: 1, newVisitor: 1 });
      await telemetry.write(siteTrafficDataset, [repeated]);
      const once = await readAnalyticsOverview(opened.database, telemetry, { siteId: site.id, from: "2026-10-20", to: "2026-10-20" });
      assert.equal(once.totals.pageviews, 3);
      assert.equal(once.totals.sessions, 2);
      assert.equal(once.totals.users, 1);
      assert.equal(once.totals.engagedSessions, 1);
      assert.equal(once.totals.newVisitors, 1);
    } finally {
      await telemetry.close();
      await opened.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("counts a cross-midnight engaged session on its start day and does not backfill after close", async () => {
    const opened = await openDatabase();
    const directory = await mkdtemp(join(tmpdir(), "sitenera-analytics-midnight-"));
    const telemetry = await openDuckDBTelemetry(join(directory, "telemetry.duckdb"));
    try {
      const site = await createCmsSiteService(opened.database).create(siteInput("midnight.example"));
      await writeAnalyticsSettings(opened.database, { siteId: site.id, consent: "exempt", timezone: "UTC" });
      const startedAt = Date.parse("2026-06-14T23:50:00Z");
      await telemetry.write(siteTrafficDataset, [
        traffic(site.id, new Date(startedAt), "page_view", "midnight-view", "/pricing", 1, "2026-06-14", startedAt, "midnight-session"),
        traffic(site.id, new Date("2026-06-15T00:10:00Z"), "engagement", "midnight-view", "/pricing", 1, "2026-06-14", startedAt, "midnight-session"),
      ]);
      await closeAnalyticsPeriods(opened.database, telemetry, new Date("2026-06-16T12:00:00Z"));
      const started = await rollupRow(opened.database, site.id, "2026-06-14");
      const nextDay = await rollupRow(opened.database, site.id, "2026-06-15");
      assert.equal(started?.pageviews, 1);
      assert.equal(started?.sessions, 1);
      assert.equal(started?.engaged_sessions, 1);
      assert.equal(started?.engagement_ms, 0);
      assert.equal(nextDay?.pageviews, 0);
      assert.equal(nextDay?.sessions, 0);
      assert.equal(nextDay?.engaged_sessions, 0);
      assert.equal(nextDay?.engagement_ms, 1000);
      await telemetry.write(siteTrafficDataset, [
        traffic(site.id, new Date("2026-06-16T02:00:00Z"), "engagement", "midnight-later", "/pricing", 1, "2026-06-14", startedAt, "midnight-session"),
      ]);
      await closeAnalyticsPeriods(opened.database, telemetry, new Date("2026-06-16T12:00:00Z"));
      const frozen = await rollupRow(opened.database, site.id, "2026-06-14");
      const later = await rollupRow(opened.database, site.id, "2026-06-16");
      assert.equal(frozen?.engaged_sessions, 1);
      assert.equal(frozen?.engagement_ms, 0);
      assert.equal(later?.engaged_sessions, 0);
      assert.equal(later?.engagement_ms, 1000);
    } finally {
      await telemetry.close();
      await opened.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("writes a zero site row for each empty day in the window while collection is on", async () => {
    const opened = await openDatabase();
    const directory = await mkdtemp(join(tmpdir(), "sitenera-analytics-empty-"));
    const telemetry = await openDuckDBTelemetry(join(directory, "telemetry.duckdb"));
    try {
      const now = new Date("2026-06-16T12:00:00Z");
      const site = await createCmsSiteService(opened.database).create(siteInput("empty-close.example"));
      await writeAnalyticsSettings(opened.database, { siteId: site.id, consent: "exempt", timezone: "UTC" });
      await telemetry.write(siteTrafficDataset, [
        traffic(site.id, new Date("2026-06-16T03:00:00Z"), "engagement", "today-stay", "/pricing", 1),
      ]);
      await closeAnalyticsPeriods(opened.database, telemetry, now);
      const today = localDay(now, "UTC");
      const oldest = firstRetainedLocalDay(now, "UTC", 90);
      const siteRows = await opened.database.prepare(
        "select count(*) as rows from analytics_rollups where grain = 'day' and dimension_type = 'site'",
      ).first<{ rows: number }>();
      const dimensions = await opened.database.prepare(
        "select count(*) as rows from analytics_rollups where dimension_type in ('entry', 'locale', 'channel')",
      ).first<{ rows: number }>();
      const openToday = await opened.database.prepare(
        "select pageviews, sessions, engaged_sessions, engagement_ms, users_available, final, totals_applied from analytics_rollups where grain = 'day' and dimension_type = 'site' and period_start = '2026-06-16'",
      ).first<{ pageviews: number; sessions: number; engaged_sessions: number; engagement_ms: number; users_available: number; final: number; totals_applied: number }>();
      const closed = await opened.database.prepare(
        "select pageviews, users_available, final, totals_applied from analytics_rollups where grain = 'day' and dimension_type = 'site' and period_start = '2026-06-15'",
      ).first<{ pageviews: number; users_available: number; final: number; totals_applied: number }>();
      assert.equal(Number(siteRows?.rows ?? 0), localDaySpan(oldest, today));
      assert.equal(Number(dimensions?.rows ?? 0), 0);
      assert.equal(openToday?.pageviews, 0);
      assert.equal(openToday?.sessions, 0);
      assert.equal(openToday?.engaged_sessions, 1);
      assert.equal(openToday?.engagement_ms, 1000);
      assert.equal(openToday?.users_available, 1);
      assert.equal(openToday?.final, 0);
      assert.equal(openToday?.totals_applied, 0);
      assert.equal(closed?.pageviews, 0);
      assert.equal(closed?.users_available, 1);
      assert.equal(closed?.final, 1);
      assert.equal(closed?.totals_applied, 1);
      await closeAnalyticsPeriods(opened.database, telemetry, now);
      const again = await opened.database.prepare(
        "select count(*) as rows from analytics_rollups where grain = 'day' and dimension_type = 'site'",
      ).first<{ rows: number }>();
      assert.equal(Number(again?.rows ?? 0), localDaySpan(oldest, today));
      const report = await readAnalyticsOverview(opened.database, telemetry, { siteId: site.id, from: "2026-06-15", to: "2026-06-15" });
      assert.equal(report.scope, "rollup");
      assert.equal(report.totals.pageviews, 0);
      assert.equal(report.totals.users, 0);
      assert.equal(report.usersAvailable, true);
      assert.equal(report.series.find((row) => row.day === "2026-06-15")?.users, 0);
      assert.equal(report.comparison?.from, "2026-06-14");
      assert.equal(report.comparison?.to, "2026-06-14");
      assert.equal(report.comparison?.pageviews, 0);
      assert.equal(report.comparison?.users, 0);
      assert.equal(report.yearAgo, null);
      assert.equal(report.quality.returningVisitors, 0);
      assert.equal(report.quality.pagesPerUser, null);
      assert.equal(report.quality.pagesPerSession, null);
      assert.equal(report.quality.bounceRate, null);
      assert.equal(report.pages.length, 0);
      assert.equal(report.locales.length, 0);
      assert.equal(report.channels.length, 0);
      const openReport = await readAnalyticsOverview(opened.database, telemetry, { siteId: site.id, from: "2026-06-16", to: "2026-06-16" });
      assert.equal(openReport.scope, "rollup");
      assert.equal(openReport.totals.pageviews, 0);
      assert.equal(openReport.totals.sessions, 0);
      assert.equal(openReport.totals.engagedSessions, 1);
      assert.equal(openReport.totals.engagementMs, 1000);
      assert.equal(openReport.totals.users, 0);
      assert.equal(openReport.usersAvailable, true);
      assert.equal(openReport.pages.length, 0);
      assert.equal(openReport.locales.length, 0);
      assert.equal(openReport.channels.length, 0);
    } finally {
      await telemetry.close();
      await opened.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("does not wipe today when the telemetry query fails", async () => {
    const opened = await openDatabase();
    try {
      const site = await createCmsSiteService(opened.database).create(siteInput("today-unavailable.example"));
      await writeAnalyticsSettings(opened.database, { siteId: site.id, consent: "exempt", timezone: "UTC" });
      await insertRollup(opened.database, site.id, "day", "2026-06-16", 7, 3, { final: 0, totalsApplied: 0, sessions: 2, engagementMs: 40 });
      await closeAnalyticsPeriods(opened.database, unavailableTelemetry(), new Date("2026-06-16T12:00:00Z"));
      const today = await opened.database.prepare(
        "select pageviews, sessions, unique_users, engagement_ms, final, totals_applied from analytics_rollups where grain = 'day' and dimension_type = 'site' and period_start = '2026-06-16'",
      ).first<{ pageviews: number; sessions: number; unique_users: number; engagement_ms: number; final: number; totals_applied: number }>();
      const yesterday = await opened.database.prepare(
        "select count(*) as rows from analytics_rollups where period_start = '2026-06-15'",
      ).first<{ rows: number }>();
      assert.equal(today?.pageviews, 7);
      assert.equal(today?.sessions, 2);
      assert.equal(today?.unique_users, 3);
      assert.equal(today?.engagement_ms, 40);
      assert.equal(today?.final, 0);
      assert.equal(today?.totals_applied, 0);
      assert.equal(Number(yesterday?.rows ?? 0), 0);
    } finally {
      await opened.close();
    }
  });

  it("stops the close when a telemetry query hits the subrequest limit", async () => {
    const opened = await openDatabase();
    try {
      const site = await createCmsSiteService(opened.database).create(siteInput("subrequest-close.example"));
      await writeAnalyticsSettings(opened.database, { siteId: site.id, consent: "exempt", timezone: "UTC" });
      await insertRollup(opened.database, site.id, "day", "2026-06-16", 7, 3, { final: 0, totalsApplied: 0, sessions: 2, engagementMs: 40 });
      const report = await readAnalyticsOverview(opened.database, platformLimitTelemetry(), { siteId: site.id, from: "2026-10-20", to: "2026-10-21" });
      assert.match(report.note ?? "", /Telemetry query failed/);
      await assert.rejects(
        () => closeAnalyticsPeriods(opened.database, platformLimitTelemetry(), new Date("2026-06-16T12:00:00Z")),
        /Too many subrequests/,
      );
      const today = await opened.database.prepare(
        "select pageviews, sessions, unique_users, engagement_ms, final, totals_applied from analytics_rollups where grain = 'day' and dimension_type = 'site' and period_start = '2026-06-16'",
      ).first<{ pageviews: number; sessions: number; unique_users: number; engagement_ms: number; final: number; totals_applied: number }>();
      const yesterday = await opened.database.prepare(
        "select count(*) as rows from analytics_rollups where period_start = '2026-06-15'",
      ).first<{ rows: number }>();
      assert.equal(today?.pageviews, 7);
      assert.equal(today?.sessions, 2);
      assert.equal(today?.unique_users, 3);
      assert.equal(today?.engagement_ms, 40);
      assert.equal(today?.final, 0);
      assert.equal(today?.totals_applied, 0);
      assert.equal(Number(yesterday?.rows ?? 0), 0);
    } finally {
      await opened.close();
    }
  });

  it("keeps today when a later entry query hits the subrequest limit", async () => {
    const opened = await openDatabase();
    try {
      const site = await createCmsSiteService(opened.database).create(siteInput("subrequest-entry.example"));
      await writeAnalyticsSettings(opened.database, { siteId: site.id, consent: "exempt", timezone: "UTC" });
      await assert.rejects(
        () => closeAnalyticsPeriods(opened.database, platformLimitOnGroupedTelemetry(), new Date("2026-06-16T12:00:00Z")),
        /Too many subrequests/,
      );
      const today = await opened.database.prepare(
        "select pageviews, final, totals_applied from analytics_rollups where grain = 'day' and dimension_type = 'site' and period_start = '2026-06-16'",
      ).first<{ pageviews: number; final: number; totals_applied: number }>();
      const yesterday = await opened.database.prepare(
        "select count(*) as rows from analytics_rollups where period_start = '2026-06-15'",
      ).first<{ rows: number }>();
      const entries = await opened.database.prepare(
        "select count(*) as rows from analytics_rollups where dimension_type = 'entry'",
      ).first<{ rows: number }>();
      assert.equal(today?.pageviews, 4);
      assert.equal(today?.final, 0);
      assert.equal(today?.totals_applied, 0);
      assert.equal(Number(yesterday?.rows ?? 0), 0);
      assert.equal(Number(entries?.rows ?? 0), 0);
    } finally {
      await opened.close();
    }
  });

  it("stops before writing a day when the entry total query hits the subrequest limit", async () => {
    const opened = await openDatabase();
    try {
      const site = await createCmsSiteService(opened.database).create(siteInput("subrequest-total.example"));
      await writeAnalyticsSettings(opened.database, { siteId: site.id, consent: "exempt", timezone: "UTC" });
      await assert.rejects(
        () => closeAnalyticsPeriods(opened.database, platformLimitOnEntryTotalTelemetry(), new Date("2026-06-16T12:00:00Z")),
        /Too many subrequests/,
      );
      const today = await opened.database.prepare(
        "select pageviews, final, totals_applied from analytics_rollups where grain = 'day' and dimension_type = 'site' and period_start = '2026-06-16'",
      ).first<{ pageviews: number; final: number; totals_applied: number }>();
      const yesterday = await opened.database.prepare(
        "select count(*) as rows from analytics_rollups where period_start = '2026-06-15'",
      ).first<{ rows: number }>();
      assert.equal(today?.pageviews, 4);
      assert.equal(today?.final, 0);
      assert.equal(today?.totals_applied, 0);
      assert.equal(Number(yesterday?.rows ?? 0), 0);
    } finally {
      await opened.close();
    }
  });

  it("does not commit entry rows when the language query hits the subrequest limit", async () => {
    const opened = await openDatabase();
    try {
      const site = await createCmsSiteService(opened.database).create(siteInput("subrequest-locale.example"));
      await writeAnalyticsSettings(opened.database, { siteId: site.id, consent: "exempt", timezone: "UTC" });
      await assert.rejects(
        () => closeAnalyticsPeriods(opened.database, platformLimitOnLocaleTelemetry(), new Date("2026-06-16T12:00:00Z")),
        /Too many subrequests/,
      );
      const today = await opened.database.prepare(
        "select pageviews, final, totals_applied from analytics_rollups where grain = 'day' and dimension_type = 'site' and period_start = '2026-06-16'",
      ).first<{ pageviews: number; final: number; totals_applied: number }>();
      const yesterday = await opened.database.prepare(
        "select count(*) as rows from analytics_rollups where period_start = '2026-06-15'",
      ).first<{ rows: number }>();
      const entries = await opened.database.prepare(
        "select count(*) as rows from analytics_rollups where dimension_type = 'entry'",
      ).first<{ rows: number }>();
      assert.equal(today?.pageviews, 4);
      assert.equal(today?.final, 0);
      assert.equal(today?.totals_applied, 0);
      assert.equal(Number(yesterday?.rows ?? 0), 0);
      assert.equal(Number(entries?.rows ?? 0), 0);
    } finally {
      await opened.close();
    }
  });

  it("keeps a closed day when an older language query hits the subrequest limit", async () => {
    const opened = await openDatabase();
    try {
      const site = await createCmsSiteService(opened.database).create(siteInput("subrequest-older.example"));
      await writeAnalyticsSettings(opened.database, { siteId: site.id, consent: "exempt", timezone: "UTC" });
      let maintained = 0;
      const telemetry = {
        ...platformLimitOnOlderLocaleTelemetry(),
        async maintain() {
          maintained += 1;
          return { strategy: "application" as const, deleted: 0 };
        },
      };
      await assert.rejects(
        () => closeAnalyticsPeriods(opened.database, telemetry, new Date("2026-06-16T12:00:00Z")),
        /Too many subrequests/,
      );
      const today = await opened.database.prepare(
        "select pageviews, final, totals_applied from analytics_rollups where grain = 'day' and dimension_type = 'site' and period_start = '2026-06-16'",
      ).first<{ pageviews: number; final: number; totals_applied: number }>();
      const closed = await opened.database.prepare(
        "select pageviews, final, totals_applied from analytics_rollups where grain = 'day' and dimension_type = 'site' and period_start = '2026-06-15'",
      ).first<{ pageviews: number; final: number; totals_applied: number }>();
      const entry = await opened.database.prepare(
        "select dimension_key, pageviews from analytics_rollups where grain = 'day' and dimension_type = 'entry' and period_start = '2026-06-15'",
      ).all<{ dimension_key: string; pageviews: number }>();
      const older = await opened.database.prepare(
        "select count(*) as rows from analytics_rollups where period_start <= '2026-06-14'",
      ).first<{ rows: number }>();
      assert.equal(today?.pageviews, 4);
      assert.equal(today?.final, 0);
      assert.equal(today?.totals_applied, 0);
      assert.equal(closed?.pageviews, 4);
      assert.equal(closed?.final, 1);
      assert.equal(closed?.totals_applied, 1);
      assert.deepEqual(entry.results.map((row) => [row.dimension_key, row.pageviews]), [["00000000-0000-4000-8000-0000000000c3", 4]]);
      assert.equal(Number(older?.rows ?? 0), 0);
      assert.equal(maintained, 0);
    } finally {
      await opened.close();
    }
  });

  it("leaves yesterday open until one hour after it ends", async () => {
    const opened = await openDatabase();
    const directory = await mkdtemp(join(tmpdir(), "sitenera-analytics-hour-"));
    const telemetry = await openDuckDBTelemetry(join(directory, "telemetry.duckdb"));
    try {
      const site = await createCmsSiteService(opened.database).create(siteInput("hour-close.example"));
      await writeAnalyticsSettings(opened.database, { siteId: site.id, consent: "exempt", timezone: "UTC" });
      await telemetry.write(siteTrafficDataset, [
        traffic(site.id, new Date("2026-06-15T12:00:00Z"), "page_view", "hour-view", "/pricing", 1),
      ]);
      await closeAnalyticsPeriods(opened.database, telemetry, new Date("2026-06-16T00:30:00Z"));
      const waiting = await opened.database.prepare(
        "select count(*) as rows from analytics_rollups where period_start = '2026-06-15'",
      ).first<{ rows: number }>();
      const earlier = await opened.database.prepare(
        "select pageviews, final, totals_applied from analytics_rollups where grain = 'day' and dimension_type = 'site' and period_start = '2026-06-14'",
      ).first<{ pageviews: number; final: number; totals_applied: number }>();
      const today = await opened.database.prepare(
        "select pageviews, final from analytics_rollups where grain = 'day' and dimension_type = 'site' and period_start = '2026-06-16'",
      ).first<{ pageviews: number; final: number }>();
      assert.equal(Number(waiting?.rows ?? 0), 0);
      assert.equal(earlier?.pageviews, 0);
      assert.equal(earlier?.final, 1);
      assert.equal(earlier?.totals_applied, 1);
      assert.equal(today?.pageviews, 0);
      assert.equal(today?.final, 0);
      await closeAnalyticsPeriods(opened.database, telemetry, new Date("2026-06-16T01:00:00Z"));
      const closed = await opened.database.prepare(
        "select pageviews, final, totals_applied from analytics_rollups where grain = 'day' and dimension_type = 'site' and period_start = '2026-06-15'",
      ).first<{ pageviews: number; final: number; totals_applied: number }>();
      const entry = await opened.database.prepare(
        "select dimension_key, pageviews from analytics_rollups where grain = 'day' and dimension_type = 'entry' and period_start = '2026-06-15'",
      ).all<{ dimension_key: string; pageviews: number }>();
      assert.equal(closed?.pageviews, 1);
      assert.equal(closed?.final, 1);
      assert.equal(closed?.totals_applied, 1);
      assert.deepEqual(entry.results.map((row) => [row.dimension_key, row.pageviews]), [["__other__", 1]]);
    } finally {
      await telemetry.close();
      await opened.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("records the first independent domain when development ignores the request host", async () => {
    const opened = await openDatabase();
    const points: TelemetryPoint[] = [];
    const cache = memoryCache();
    try {
      const sites = createCmsSiteService(opened.database);
      const site = await sites.create(siteInput());
      await writeAnalyticsSettings(opened.database, { siteId: site.id, consent: "exempt", timezone: "UTC" });
      const ignored = await collectAnalyticsHit(opened.database, recordingTelemetry(points), cache, digest(), {
        ...hit(site.id),
        host: "localhost",
      });
      assert.equal(ignored.status, "ignored");
      const accepted = await collectAnalyticsHit(opened.database, recordingTelemetry(points), cache, digest(), {
        ...hit(site.id, { consent: true }),
        host: "later.example",
        mode: "development",
      });
      assert.equal(accepted.status, "accepted");
      assert.equal(points[0]?.index, site.id);
      assert.equal(points[0]?.strings.domainHost, "example.com");
    } finally {
      await opened.close();
    }
  });

  it("stores an entry id only when that module entry exists", async () => {
    const opened = await openDatabase();
    const points: TelemetryPoint[] = [];
    try {
      const site = await createCmsSiteService(opened.database).create(siteInput("entry-id.example"));
      await writeAnalyticsSettings(opened.database, { siteId: site.id, consent: "exempt", timezone: "UTC" });
      const now = "2026-06-14T00:00:00.000Z";
      const moduleId = "00000000-0000-4000-8000-0000000000b1";
      const stored = "00000000-0000-4000-8000-0000000000c2";
      const missing = "00000000-0000-4000-8000-0000000000c1";
      await opened.database.prepare(
        "insert into cms_modules (id, key, name, group_key, type, visibility, route_prefix, sort_order, status, revision, created_at, updated_at) values (?, 'hours', 'Hours', 'content', 'model', 'public', '', 0, 'active', 1, ?, ?)",
      ).bind(moduleId, now, now).run();
      await installEntityFixture(opened.database, moduleId, { key: "hours" });
      await opened.database.prepare(
        "insert into cms_entry_hours (id, module_id, sort_order, status, revision, created_at, updated_at) values (?, ?, 0, 'active', 1, ?, ?)",
      ).bind(stored, moduleId, now, now).run();
      const send = (nonce: string, entryId: string) => {
        const input = hit(site.id, { consent: true, nonce, pageviewId: nonce });
        return collectAnalyticsHit(opened.database, recordingTelemetry(points), memoryCache(), digest(), {
          ...input,
          host: "entry-id.example",
          body: { ...input.body, entryId },
        });
      };
      assert.equal((await send("00000000-0000-4000-8000-0000000000d1", missing)).status, "accepted");
      assert.equal((await send("00000000-0000-4000-8000-0000000000d2", `  ${stored}  `)).status, "accepted");
      assert.equal((await send("00000000-0000-4000-8000-0000000000d3", "pricing")).status, "accepted");
      assert.deepEqual(points.map((point) => point.strings.entryId), ["", stored, ""]);
    } finally {
      await opened.close();
    }
  });

  it("reads a repeated entry id from cache instead of scanning entity tables", async () => {
    const opened = await openDatabase();
    const points: TelemetryPoint[] = [];
    const cache = memoryCache();
    let scans = 0;
    const database = new Proxy(opened.database, {
      get(target, prop, receiver) {
        if (prop === "prepare") {
          return (sql: string) => {
            if (sql.includes("cms_entry_") || sql.includes("from cms_modules")) scans += 1;
            return target.prepare(sql);
          };
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    }) as Database;
    try {
      const site = await createCmsSiteService(opened.database).create(siteInput("entry-cache.example"));
      await writeAnalyticsSettings(opened.database, { siteId: site.id, consent: "exempt", timezone: "UTC" });
      const now = "2026-06-14T00:00:00.000Z";
      const moduleId = "00000000-0000-4000-8000-0000000000e1";
      const stored = "00000000-0000-4000-8000-0000000000e2";
      const missing = "00000000-0000-4000-8000-0000000000e3";
      await opened.database.prepare(
        "insert into cms_modules (id, key, name, group_key, type, visibility, route_prefix, sort_order, status, revision, created_at, updated_at) values (?, 'hours', 'Hours', 'content', 'model', 'public', '', 0, 'active', 1, ?, ?)",
      ).bind(moduleId, now, now).run();
      await installEntityFixture(opened.database, moduleId, { key: "hours" });
      await opened.database.prepare(
        "insert into cms_entry_hours (id, module_id, sort_order, status, revision, created_at, updated_at) values (?, ?, 0, 'active', 1, ?, ?)",
      ).bind(stored, moduleId, now, now).run();
      const send = (nonce: string, entryId: string) => {
        const input = hit(site.id, { consent: true, nonce, pageviewId: nonce });
        return collectAnalyticsHit(database, recordingTelemetry(points), cache, digest(), {
          ...input,
          host: "entry-cache.example",
          body: { ...input.body, entryId },
        });
      };
      assert.equal((await send("00000000-0000-4000-8000-0000000000f1", stored)).status, "accepted");
      assert.ok(scans > 0);
      scans = 0;
      assert.equal((await send("00000000-0000-4000-8000-0000000000f2", stored)).status, "accepted");
      assert.equal(scans, 0);
      assert.equal((await send("00000000-0000-4000-8000-0000000000f3", missing)).status, "accepted");
      assert.ok(scans > 0);
      scans = 0;
      assert.equal((await send("00000000-0000-4000-8000-0000000000f4", missing)).status, "accepted");
      assert.equal(scans, 0);
      assert.deepEqual(points.map((point) => point.strings.entryId), [stored, stored, "", ""]);
    } finally {
      await opened.close();
    }
  });

  it("drops a stored nonce when the write fails and keeps that error when delete fails", async () => {
    const opened = await openDatabase();
    try {
      const site = await createCmsSiteService(opened.database).create(siteInput());
      await writeAnalyticsSettings(opened.database, { siteId: site.id, consent: "required", timezone: "UTC" });
      const nonce = "00000000-0000-4000-8000-000000000098";
      const key = `analytics:${site.id}:${nonce}`;
      const cleared = memoryCache();
      await assert.rejects(
        () => collectAnalyticsHit(opened.database, recordingTelemetry([]), cleared, failingDigest(), hit(site.id, { consent: true, nonce })),
        (error: unknown) => error instanceof Error && error.message === "Crypto digest domain is not configured: analytics-identity",
      );
      assert.equal(await cleared.get(key), null);

      const stuck = memoryCache();
      stuck.delete = async () => {
        throw new Error("delete failed");
      };
      const kept = "00000000-0000-4000-8000-000000000099";
      await assert.rejects(
        () => collectAnalyticsHit(opened.database, recordingTelemetry([]), stuck, failingDigest(), hit(site.id, { consent: true, nonce: kept })),
        (error: unknown) => error instanceof Error && error.message === "Crypto digest domain is not configured: analytics-identity",
      );
      assert.equal(await stuck.get(`analytics:${site.id}:${kept}`), "1");

      const partial = memoryCache();
      const put = partial.put.bind(partial);
      partial.put = async (cacheKey, value, options) => {
        await put(cacheKey, value, options);
        if (cacheKey === `analytics:${site.id}:${parked}`) throw new Error("put failed");
      };
      const parked = "00000000-0000-4000-8000-000000000097";
      await assert.rejects(
        () => collectAnalyticsHit(opened.database, recordingTelemetry([]), partial, digest(), hit(site.id, { consent: true, nonce: parked })),
        (error: unknown) => error instanceof Error && error.message === "put failed",
      );
      assert.equal(await partial.get(`analytics:${site.id}:${parked}`), "1");
    } finally {
      await opened.close();
    }
  });

  it("recognizes a visitor cookie issued before the first pageview", async () => {
    const opened = await openDatabase();
    const points: TelemetryPoint[] = [];
    try {
      const site = await createCmsSiteService(opened.database).create(siteInput());
      const now = new Date();
      const dates = [now, new Date(now.getTime() - 2 * 86_400_000)];
      for (const issuedAt of dates) {
        const input = hit(site.id, { consent: true, visitorCookie: `00000000-0000-4000-8000-000000000020.${issuedAt.toISOString()}` });
        await collectAnalyticsHit(opened.database, recordingTelemetry(points), memoryCache(), digest(), input);
      }
      assert.deepEqual(points.map((point) => point.numbers.newVisitor), [1, 0]);
      assert.equal(points[0]?.strings.visitorHash, points[1]?.strings.visitorHash);
    } finally {
      await opened.close();
    }
  });

  it("issues an HttpOnly cookie on the first permitted pageview and reuses that visitor", async () => {
    const opened = await openDatabase();
    const points: TelemetryPoint[] = [];
    const cache = memoryCache();
    try {
      const site = await createCmsSiteService(opened.database).create(siteInput());
      const input = hit(site.id, { country: "DE" });
      const initial = createRequestCookies(new Headers(), "production");
      const ignored = await collectAnalyticsHit(opened.database, recordingTelemetry(points), cache, digest(), { ...input, cookies: initial.cookie });
      const ignoredHeaders = new Headers();
      initial.applyTo(ignoredHeaders);
      assert.equal(ignored.status, "ignored");
      assert.doesNotMatch(ignoredHeaders.get("set-cookie") ?? "", /^wu_a=[^;]/);
      const consent = `${analyticsConsentCookieName}=${encodeURIComponent(JSON.stringify({ v: 1, analytics: true }))}`;
      const first = createRequestCookies(new Headers({ cookie: consent }), "production");
      const accepted = await collectAnalyticsHit(opened.database, recordingTelemetry(points), cache, digest(), { ...input, cookies: first.cookie });
      const issued = new Headers();
      first.applyTo(issued);
      assert.equal(accepted.status, "accepted");
      const cookie = issued.get("set-cookie");
      assert.match(cookie ?? "", /^wu_a=[a-f0-9-]{36}\..*; HttpOnly; Secure; SameSite=Lax$/i);
      const visitor = cookie!.split(";", 1)[0];
      const next = createRequestCookies(new Headers({ cookie: `${consent}; ${visitor}` }), "production");
      await collectAnalyticsHit(opened.database, recordingTelemetry(points), cache, digest(), {
        ...input, cookies: next.cookie, body: { ...input.body, nonce: crypto.randomUUID(), pageSequence: 2 },
      });
      const retained = new Headers();
      next.applyTo(retained);
      assert.equal(retained.get("set-cookie"), null);
      assert.equal(points.length, 2);
      assert.equal(points[0]?.strings.visitorHash, points[1]?.strings.visitorHash);
    } finally {
      await opened.close();
    }
  });

  it("migrates the existing analytics identity to public APIs without sending it on HTML requests", async () => {
    const opened = await openDatabase();
    const points: TelemetryPoint[] = [];
    const cache = memoryCache();
    const jar = new CookieJar();
    const page = "https://example.com/ja-jp";
    const endpoint = "https://example.com/_/public/analytics/collect";
    const visitor = `00000000-0000-4000-8000-000000000020.${new Date(Date.now() - 86_400_000).toISOString()}`;
    jar.setCookieSync("wu_a=" + visitor + "; Path=/; Secure; HttpOnly", page);
    try {
      const site = await createCmsSiteService(opened.database).create(siteInput());
      const send = async (country: string, scopeVisitorCookie: boolean, sequence: number) => {
        const cookies = createRequestCookies(new Headers({ cookie: jar.getCookieStringSync(endpoint) }), "production");
        const input = hit(site.id, { country, nonce: crypto.randomUUID() });
        const result = await collectAnalyticsHit(opened.database, recordingTelemetry(points), cache, digest(), {
          ...input, cookies: cookies.cookie, scopeVisitorCookie, body: { ...input.body, pageSequence: sequence },
        });
        const headers = new Headers();
        cookies.applyTo(headers);
        const lines = headers.getSetCookie();
        for (const line of lines) jar.setCookieSync(line, endpoint);
        return { result, lines };
      };
      const first = await send("US", true, 1);
      assert.equal(first.result.status, "accepted");
      assert.equal(first.lines.length, 2);
      assert.match(first.lines[0]!, /; Max-Age=\d+; Path=\/_\/public; HttpOnly; Secure; SameSite=Lax$/);
      assert.ok(Number(/Max-Age=(\d+)/.exec(first.lines[0]!)?.[1]) < 400 * 86_400);
      assert.match(first.lines[1]!, /^wu_a=; Max-Age=0; Expires=[^;]+; Path=\/;/);
      assert.equal(jar.getCookieStringSync(page), "");
      assert.equal(decodeURIComponent(jar.getCookieStringSync(endpoint)), "wu_a_public=" + visitor);
      assert.equal(jar.getCookieStringSync("https://example.com/_/public/survey/submit"), jar.getCookieStringSync(endpoint));
      const retained = await send("US", false, 2);
      assert.equal(retained.result.status, "accepted");
      assert.equal(retained.lines.length, 0);
      assert.equal(points[0]?.strings.visitorHash, points[1]?.strings.visitorHash);
      const refused = await send("DE", true, 2);
      assert.equal(refused.result.status, "ignored");
      assert.ok(refused.lines.some(line => /^wu_a_public=; Max-Age=0; Expires=[^;]+; Path=\/_\/public;/.test(line)));
      assert.equal(jar.getCookieStringSync(endpoint), "");
    } finally {
      await opened.close();
    }
  });

  it("records a click without counting it as a page view", async () => {
    const opened = await openDatabase();
    const points: TelemetryPoint[] = [];
    try {
      const site = await createCmsSiteService(opened.database).create(siteInput());
      await writeAnalyticsSettings(opened.database, { siteId: site.id, consent: "required", timezone: "UTC" });
      const accepted = await collectAnalyticsHit(opened.database, recordingTelemetry(points), memoryCache(), digest(), hit(site.id, {
        consent: true,
        kind: "click",
        action: "Sign in",
        userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36",
      }));
      assert.equal(accepted.status, "accepted");
      assert.equal(points[0]?.strings.event, "click");
      assert.equal(points[0]?.strings.action, "Sign in");
      assert.equal(points[0]?.strings.os, "windows");
      assert.equal(points.filter((point) => point.strings.event === "page_view").length, 0);
    } finally {
      await opened.close();
    }
  });

  it("keeps bounce, pages per user, and last year's totals on recorded visits", async () => {
    const opened = await openDatabase();
    const directory = await mkdtemp(join(tmpdir(), "sitenera-analytics-quality-"));
    const telemetry = await openDuckDBTelemetry(join(directory, "telemetry.duckdb"));
    try {
      const site = await createCmsSiteService(opened.database).create(siteInput("quality.example"));
      await writeAnalyticsSettings(opened.database, { siteId: site.id, consent: "exempt", timezone: "UTC" });
      const started = Date.parse("2026-10-20T10:00:00Z");
      await telemetry.write(siteTrafficDataset, [
        traffic(site.id, new Date(started), "page_view", "bounce-view", "/bounce", 1, "2026-10-20", started, "bounce"),
        traffic(site.id, new Date(started + 1_000), "page_view", "engaged-view", "/engaged", 1, "2026-10-20", started, "engaged"),
        traffic(site.id, new Date(started + 2_000), "engagement", "engaged-view", "/engaged", 1, "2026-10-20", started, "engaged"),
        traffic(site.id, new Date(started + 3_000), "page_view", "deep-1", "/deep", 1, "2026-10-20", started, "deep"),
        traffic(site.id, new Date(started + 4_000), "page_view", "deep-2", "/next", 2, "2026-10-20", started, "deep"),
        traffic(site.id, new Date(started + 5_000), "engagement", "old-view", "/old", 1, "2026-10-19", Date.parse("2026-10-19T12:00:00Z"), "old"),
        traffic(site.id, new Date(started + 6_000), "page_view", "missing-start", "/orphan", 2, "2026-10-20", started, "orphan"),
      ]);
      await insertRollup(opened.database, site.id, "day", "2025-10-20", 9, 2);
      const report = await readAnalyticsOverview(opened.database, telemetry, { siteId: site.id, from: "2026-10-20", to: "2026-10-20" });
      assert.equal(report.totals.sessions, 3);
      assert.equal(report.totals.pageviews, 5);
      assert.equal(report.totals.users, 1);
      assert.equal(report.quality.pagesPerSession, 1.7);
      assert.equal(report.quality.pagesPerUser, 5);
      assert.equal(report.quality.bounceRate, 1 / 3);
      assert.equal(report.comparison?.from, "2026-10-19");
      assert.equal(report.comparison?.pageviews, 0);
      assert.equal(report.yearAgo?.from, "2025-10-20");
      assert.equal(report.yearAgo?.pageviews, 9);
      assert.equal(report.yearAgo?.users, 2);
      assert.equal(report.yearAgo?.sessions, 0);
      const returning = traffic(site.id, new Date("2026-10-21T10:00:00Z"), "page_view", "return-view", "/return", 1, "2026-10-21", Date.parse("2026-10-21T10:00:00Z"), "return");
      await telemetry.write(siteTrafficDataset, [
        { ...returning, numbers: { ...returning.numbers, day: 20261020 } },
      ]);
      const stayed = await readAnalyticsOverview(opened.database, telemetry, { siteId: site.id, from: "2026-10-20", to: "2026-10-21" });
      assert.equal(stayed.retention.available, true);
      assert.equal(stayed.retention.cohorts.find((row) => row.day === "2026-10-20")?.day1, 1);
      assert.equal(stayed.retention.streaks.find((row) => row.key === "2")?.pageviews, 1);
      const hourly = [];
      for (let hour = 0; hour < 24; hour += 1) {
        const copies = hour < 20 ? 2 : 1;
        for (let copy = 0; copy < copies; copy += 1) {
          const point = traffic(site.id, new Date(Date.UTC(2026, 9, 22, hour)), "page_view", `hour-${hour}-${copy}`, `/hour/${hour}`, 1, "2026-10-22", Date.parse("2026-10-22T12:00:00Z"), `hour-session-${hour}-${copy}`);
          hourly.push({ ...point, numbers: { ...point.numbers, hour: (hour + 7) % 24 } });
        }
      }
      await telemetry.write(siteTrafficDataset, hourly);
      const hours = await readAnalyticsOverview(opened.database, telemetry, { siteId: site.id, from: "2026-10-22", to: "2026-10-22" });
      assert.equal(hours.hours.length, 24);
      assert.equal(hours.hours.find((row) => row.key === "0")?.pageviews, 2);
      assert.equal(hours.hours.find((row) => row.key === "23")?.pageviews, 1);
      const referred = [];
      for (let index = 0; index < 3; index += 1) {
        const point = traffic(site.id, new Date("2026-10-23T12:00:00Z"), "page_view", `empty-ref-${index}`, "/ref", 1, "2026-10-23", Date.parse("2026-10-23T12:00:00Z"), `empty-ref-${index}`);
        referred.push({ ...point, strings: { ...point.strings, referrerHost: "" } });
      }
      for (let index = 0; index < 20; index += 1) {
        const point = traffic(site.id, new Date("2026-10-23T12:00:00Z"), "page_view", `ref-${index}`, "/ref", 1, "2026-10-23", Date.parse("2026-10-23T12:00:00Z"), `ref-${index}`);
        referred.push({ ...point, strings: { ...point.strings, referrerHost: `ref-${index}.example` } });
      }
      await telemetry.write(siteTrafficDataset, referred);
      const sources = await readAnalyticsOverview(opened.database, telemetry, { siteId: site.id, from: "2026-10-23", to: "2026-10-23" });
      assert.equal(sources.referrers.length, 20);
      assert.equal(sources.referrers.some((row) => row.key === ""), false);
    } finally {
      await telemetry.close();
      await opened.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("keeps archived entries alongside 100 live entries when the empty entry id is the largest group", async () => {
    const opened = await openDatabase();
    try {
      const site = await createCmsSiteService(opened.database).create(siteInput("entries.example"));
      await writeAnalyticsSettings(opened.database, { siteId: site.id, consent: "exempt", timezone: "UTC" });
      const archived = "00000000-0000-4000-8000-0000000000aa";
      const dropped = "00000000-0000-4000-8000-000000000099";
      const old = new Date(Date.now() - 100 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
      const today = new Date().toISOString().slice(0, 10);
      await insertRollup(opened.database, site.id, "day", old, 10000, 0, { dimension: "entry", key: archived });
      let entryLimit = 0;
      const telemetry: TelemetryEngine = {
        ...idleTelemetry(),
        async query(_dataset, query) {
          const group = query.groupBy?.[0];
          if (group === "entryId") {
            entryLimit = query.limit ?? 0;
            const ids = Array.from({ length: 100 }, (_, index) => ({
              entryId: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
              pageviews: 100 - index,
            }));
            const rows = [{ entryId: "", pageviews: 500 }, ...ids];
            return { rows: rows.slice(0, query.limit ?? rows.length), sampled: false, accuracy: "exact" };
          }
          if (group === "path" && query.where?.some((filter) => filter.field === "entryId" && filter.value === "")) {
            return { rows: [{ path: "/system", pageviews: 1 }], sampled: false, accuracy: "exact" };
          }
          if (query.groupBy?.length) return { rows: [], sampled: false, accuracy: "exact" };
          return { rows: [{ pageviews: 1, users: 1, sessions: 1, newVisitors: 0, engagementMs: 0, engagedSessions: 0 }], sampled: false, accuracy: "exact" };
        },
      };
      const report = await readAnalyticsOverview(opened.database, telemetry, { siteId: site.id, from: old, to: today });
      const named = report.pages.filter((row) => row.key !== "/system" && row.key !== "__other__");
      assert.equal(entryLimit, 101);
      assert.equal(report.scope, "mixed");
      assert.equal(named.length, 101);
      assert.equal(named.some((row) => row.key === archived), true);
      assert.equal(named.some((row) => row.key === dropped), true);
      assert.equal(named.some((row) => row.key === ""), false);
      assert.equal(report.pages.some((row) => row.key === "__other__"), false);
      assert.equal(report.pages.at(-1)?.key, "/system");
    } finally {
      await opened.close();
    }
  });

  it("keeps 20 languages when the empty locale is the largest group", async () => {
    const opened = await openDatabase();
    try {
      const site = await createCmsSiteService(opened.database).create(siteInput("locales.example"));
      await writeAnalyticsSettings(opened.database, { siteId: site.id, consent: "exempt", timezone: "UTC" });
      const old = new Date(Date.now() - 100 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
      const today = new Date().toISOString().slice(0, 10);
      let localeLimit = 0;
      const telemetry: TelemetryEngine = {
        ...idleTelemetry(),
        async query(_dataset, query) {
          const group = query.groupBy?.[0];
          if (group === "locale") {
            localeLimit = query.limit ?? 0;
            const named = Array.from({ length: 20 }, (_, index) => ({ locale: `l${index}`, pageviews: 100 - index }));
            const rows = [{ locale: "", pageviews: 500 }, ...named];
            return { rows: rows.slice(0, query.limit ?? rows.length), sampled: false, accuracy: "exact" };
          }
          if (query.groupBy?.length) return { rows: [], sampled: false, accuracy: "exact" };
          return { rows: [{ pageviews: 1, users: 1, sessions: 1, newVisitors: 0, engagementMs: 0, engagedSessions: 0 }], sampled: false, accuracy: "exact" };
        },
      };
      const report = await readAnalyticsOverview(opened.database, telemetry, { siteId: site.id, from: old, to: today });
      const named = report.locales.filter((row) => row.key !== "__other__");
      assert.equal(report.scope, "mixed");
      assert.equal(localeLimit, 21);
      assert.equal(named.length, 20);
      assert.equal(named.some((row) => row.key === "l19"), true);
      assert.equal(named.some((row) => row.key === ""), false);
      assert.equal(report.locales.some((row) => row.key === "__other__"), false);
    } finally {
      await opened.close();
    }
  });

  it("drops the 101st live entry and keeps paths without adding other inside the window", async () => {
    const opened = await openDatabase();
    try {
      const site = await createCmsSiteService(opened.database).create(siteInput("entry-live.example"));
      await writeAnalyticsSettings(opened.database, { siteId: site.id, consent: "exempt", timezone: "UTC" });
      const today = new Date().toISOString().slice(0, 10);
      const limits = new Map<string, number>();
      const dropped = "00000000-0000-4000-8000-000000000100";
      const telemetry: TelemetryEngine = {
        ...idleTelemetry(),
        async query(_dataset, query) {
          const group = query.groupBy?.[0];
          if (group === "entryId") {
            limits.set(group, query.limit ?? 0);
            return {
              rows: Array.from({ length: query.limit ?? 0 }, (_, index) => ({
                entryId: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
                pageviews: 200 - index,
              })),
              sampled: false,
              accuracy: "exact" as const,
            };
          }
          if (group === "path" && query.where?.some((filter) => filter.field === "entryId" && filter.value === "")) {
            limits.set(group, query.limit ?? 0);
            return { rows: [{ path: "/system", pageviews: 3 }], sampled: false, accuracy: "exact" as const };
          }
          if (query.groupBy?.length) return { rows: [], sampled: false, accuracy: "exact" as const };
          return { rows: [{ pageviews: 1, users: 1, sessions: 1, newVisitors: 0, engagementMs: 0, engagedSessions: 0 }], sampled: false, accuracy: "exact" as const };
        },
      };
      const report = await readAnalyticsOverview(opened.database, telemetry, { siteId: site.id, from: today, to: today });
      const entries = report.pages.filter((row) => row.key !== "/system");
      assert.equal(report.scope, "telemetry");
      assert.equal(limits.get("entryId"), 101);
      assert.equal(limits.get("path"), 20);
      assert.equal(entries.length, 100);
      assert.equal(entries.some((row) => row.key === dropped), false);
      assert.equal(report.pages.some((row) => row.key === "__other__"), false);
      assert.equal(report.pages.at(-1)?.key, "/system");
      assert.equal(report.pages.at(-1)?.pageviews, 3);
    } finally {
      await opened.close();
    }
  });

  it("keeps 20 live languages and channels without adding other inside the window", async () => {
    const opened = await openDatabase();
    try {
      const site = await createCmsSiteService(opened.database).create(siteInput("locale-live.example"));
      await writeAnalyticsSettings(opened.database, { siteId: site.id, consent: "exempt", timezone: "UTC" });
      const today = new Date().toISOString().slice(0, 10);
      const limits = new Map<string, number>();
      const telemetry: TelemetryEngine = {
        ...idleTelemetry(),
        async query(_dataset, query) {
          const group = query.groupBy?.[0];
          if (group === "locale" || group === "channel") {
            limits.set(group, query.limit ?? 0);
            return {
              rows: Array.from({ length: query.limit ?? 0 }, (_, index) => ({
                [group]: `${group}-${index}`,
                pageviews: 100 - index,
              })),
              sampled: false,
              accuracy: "exact" as const,
            };
          }
          if (query.groupBy?.length) return { rows: [], sampled: false, accuracy: "exact" as const };
          return { rows: [{ pageviews: 1, users: 1, sessions: 1, newVisitors: 0, engagementMs: 0, engagedSessions: 0 }], sampled: false, accuracy: "exact" as const };
        },
      };
      const report = await readAnalyticsOverview(opened.database, telemetry, { siteId: site.id, from: today, to: today });
      assert.equal(report.scope, "telemetry");
      assert.equal(limits.get("locale"), 20);
      assert.equal(limits.get("channel"), 20);
      assert.equal(report.locales.length, 20);
      assert.equal(report.channels.length, 20);
      assert.equal(report.locales.some((row) => row.key === "__other__"), false);
      assert.equal(report.channels.some((row) => row.key === "__other__"), false);
      assert.equal(report.locales.some((row) => row.key === "locale-20"), false);
      assert.equal(report.channels.some((row) => row.key === "channel-20"), false);
    } finally {
      await opened.close();
    }
  });

  it("keeps a blank locale inside the 20 live language rows", async () => {
    const opened = await openDatabase();
    try {
      const site = await createCmsSiteService(opened.database).create(siteInput("locale-live-blank.example"));
      await writeAnalyticsSettings(opened.database, { siteId: site.id, consent: "exempt", timezone: "UTC" });
      const today = new Date().toISOString().slice(0, 10);
      let localeLimit = 0;
      const telemetry: TelemetryEngine = {
        ...idleTelemetry(),
        async query(_dataset, query) {
          if (query.groupBy?.[0] === "locale") {
            localeLimit = query.limit ?? 0;
            const named = Array.from({ length: 20 }, (_, index) => ({ locale: `l${String(index).padStart(2, "0")}`, pageviews: 20 - index }));
            const rows = [{ locale: "", pageviews: 500 }, ...named];
            return { rows: rows.slice(0, query.limit ?? rows.length), sampled: false, accuracy: "exact" };
          }
          if (query.groupBy?.length) return { rows: [], sampled: false, accuracy: "exact" };
          return { rows: [{ pageviews: 1, users: 1, sessions: 1, newVisitors: 0, engagementMs: 0, engagedSessions: 0 }], sampled: false, accuracy: "exact" };
        },
      };
      const report = await readAnalyticsOverview(opened.database, telemetry, { siteId: site.id, from: today, to: today });
      assert.equal(report.scope, "telemetry");
      assert.equal(localeLimit, 20);
      assert.equal(report.locales.length, 20);
      assert.equal(report.locales.find((row) => row.key === "")?.pageviews, 500);
      assert.equal(report.locales.find((row) => row.key === "l18")?.pageviews, 2);
      assert.equal(report.locales.some((row) => row.key === "l19"), false);
      assert.equal(report.locales.some((row) => row.key === "__other__"), false);
    } finally {
      await opened.close();
    }
  });

  it("folds the 21st live language and channel into other when the range crosses the window", async () => {
    const opened = await openDatabase();
    try {
      const site = await createCmsSiteService(opened.database).create(siteInput("locale-cap.example"));
      await writeAnalyticsSettings(opened.database, { siteId: site.id, consent: "exempt", timezone: "UTC" });
      const old = new Date(Date.now() - 100 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
      const today = new Date().toISOString().slice(0, 10);
      const limits = new Map<string, number>();
      const telemetry: TelemetryEngine = {
        ...idleTelemetry(),
        async query(_dataset, query) {
          const group = query.groupBy?.[0];
          if (group === "locale" || group === "channel") {
            limits.set(group, query.limit ?? 0);
            return {
              rows: Array.from({ length: 21 }, (_, index) => ({
                [group]: `${group}-${index}`,
                pageviews: 100 - index,
              })),
              sampled: false,
              accuracy: "exact" as const,
            };
          }
          if (query.groupBy?.length) return { rows: [], sampled: false, accuracy: "exact" as const };
          return { rows: [{ pageviews: 1, users: 1, sessions: 1, newVisitors: 0, engagementMs: 0, engagedSessions: 0 }], sampled: false, accuracy: "exact" as const };
        },
      };
      const report = await readAnalyticsOverview(opened.database, telemetry, { siteId: site.id, from: old, to: today });
      const locales = report.locales.filter((row) => row.key !== "__other__");
      const channels = report.channels.filter((row) => row.key !== "__other__");
      assert.equal(report.scope, "mixed");
      assert.equal(limits.get("locale"), 21);
      assert.equal(limits.get("channel"), 21);
      assert.equal(locales.length, 20);
      assert.equal(channels.length, 20);
      assert.equal(locales.some((row) => row.key === "locale-20"), false);
      assert.equal(channels.some((row) => row.key === "channel-20"), false);
      assert.equal(report.locales.find((row) => row.key === "__other__")?.pageviews, 80);
      assert.equal(report.channels.find((row) => row.key === "__other__")?.pageviews, 80);
    } finally {
      await opened.close();
    }
  });

  it("does not add the first retained day twice when the range crosses the window", async () => {
    const opened = await openDatabase();
    try {
      const site = await createCmsSiteService(opened.database).create(siteInput("boundary.example"));
      await writeAnalyticsSettings(opened.database, { siteId: site.id, consent: "exempt", timezone: "UTC" });
      const retained = firstRetainedLocalDay(new Date(), "UTC");
      const previous = previousLocalDay(retained);
      const kept = "00000000-0000-4000-8000-0000000000aa";
      const skipped = "00000000-0000-4000-8000-0000000000bb";
      await insertRollup(opened.database, site.id, "day", previous, 7, 1);
      await insertRollup(opened.database, site.id, "day", retained, 50, 1);
      await insertRollup(opened.database, site.id, "day", previous, 4, 0, { dimension: "entry", key: kept });
      await insertRollup(opened.database, site.id, "day", retained, 9, 0, { dimension: "entry", key: skipped });
      await insertRollup(opened.database, site.id, "day", previous, 2, 0, { dimension: "locale", key: "en" });
      await insertRollup(opened.database, site.id, "day", retained, 6, 0, { dimension: "locale", key: "fr" });
      await insertRollup(opened.database, site.id, "day", previous, 5, 0, { dimension: "channel", key: "direct" });
      await insertRollup(opened.database, site.id, "day", retained, 8, 0, { dimension: "channel", key: "referral" });
      const telemetry: TelemetryEngine = {
        ...idleTelemetry(),
        async query(_dataset, query) {
          if (query.groupBy?.length) return { rows: [], sampled: false, accuracy: "exact" };
          return { rows: [{ ...(query.groupByDay ? { calendarDay: String(query.where?.find((item) => item.field === "timestamp" && item.op === "gte")?.value).slice(0, 10) } : {}), pageviews: 3, users: 1, sessions: 1, newVisitors: 0, engagementMs: 0, engagedSessions: 0 }], sampled: false, accuracy: "exact" };
        },
      };
      const report = await readAnalyticsOverview(opened.database, telemetry, { siteId: site.id, from: previous, to: retained });
      assert.equal(report.scope, "mixed");
      assert.equal(report.series.find((row) => row.day === previous)?.pageviews, 7);
      assert.equal(report.series.find((row) => row.day === retained)?.pageviews, 3);
      assert.equal(report.totals.users, null);
      assert.equal(report.series.find((row) => row.day === previous)?.users, null);
      assert.equal(report.series.find((row) => row.day === retained)?.users, null);
      assert.equal(report.totals.pageviews, 10);
      assert.deepEqual(report.pages, [{ key: kept, pageviews: 4 }]);
      assert.deepEqual(report.locales, [{ key: "en", pageviews: 2 }]);
      assert.deepEqual(report.channels, [{ key: "direct", pageviews: 5 }]);
    } finally {
      await opened.close();
    }
  });

  it("does not add the first retained day twice in a comparison that crosses the window", async () => {
    const opened = await openDatabase();
    try {
      const site = await createCmsSiteService(opened.database).create(siteInput("comparison-boundary.example"));
      await writeAnalyticsSettings(opened.database, { siteId: site.id, consent: "exempt", timezone: "UTC" });
      const retained = firstRetainedLocalDay(new Date(), "UTC");
      let from = retained;
      for (let index = 0; index < 5; index += 1) from = nextLocalDay(from);
      let to = from;
      for (let index = 0; index < 5; index += 1) to = nextLocalDay(to);
      const before = previousLocalDay(retained);
      await insertRollup(opened.database, site.id, "day", before, 7, 1, { sessions: 4, newVisitors: 2 });
      await insertRollup(opened.database, site.id, "day", retained, 50, 1, { sessions: 50, newVisitors: 50 });
      const telemetry: TelemetryEngine = {
        ...idleTelemetry(),
        async query(_dataset, query) {
          if (query.groupBy?.length) return { rows: [], sampled: false, accuracy: "exact" };
          return { rows: [{ ...(query.groupByDay ? { calendarDay: String(query.where?.find((item) => item.field === "timestamp" && item.op === "gte")?.value).slice(0, 10) } : {}), pageviews: 3, users: 1, sessions: 1, newVisitors: 0, engagementMs: 0, engagedSessions: 0 }], sampled: false, accuracy: "exact" };
        },
      };
      const report = await readAnalyticsOverview(opened.database, telemetry, { siteId: site.id, from, to });
      const span = localDaySpan(from, to);
      let comparisonFrom = previousLocalDay(from);
      for (let index = 1; index < span; index += 1) comparisonFrom = previousLocalDay(comparisonFrom);
      assert.equal(report.scope, "telemetry");
      assert.equal(report.totals.pageviews, 3);
      assert.equal(report.comparison?.from, comparisonFrom);
      assert.equal(report.comparison?.to, previousLocalDay(from));
      assert.equal(comparisonFrom < retained, true);
      assert.equal((report.comparison?.to ?? "") >= retained, true);
      assert.equal(report.comparison?.pageviews, 10);
      assert.equal(report.comparison?.sessions, 5);
      assert.equal(report.comparison?.newVisitors, 2);
      assert.equal(report.comparison?.users, null);
    } finally {
      await opened.close();
    }
  });

  it("adds both languages of one entry into a single daily entry row", async () => {
    const opened = await openDatabase();
    const directory = await mkdtemp(join(tmpdir(), "sitenera-analytics-entry-locale-"));
    const telemetry = await openDuckDBTelemetry(join(directory, "telemetry.duckdb"));
    try {
      const site = await createCmsSiteService(opened.database).create(siteInput("entry-locale.example"));
      await writeAnalyticsSettings(opened.database, { siteId: site.id, consent: "exempt", timezone: "UTC" });
      const entryId = "00000000-0000-4000-8000-0000000000ab";
      const zh = traffic(site.id, new Date("2026-06-14T01:00:00Z"), "page_view", "pv-zh", "/zh/pricing", 1);
      const en = traffic(site.id, new Date("2026-06-14T02:00:00Z"), "page_view", "pv-en", "/pricing", 1);
      zh.strings = { ...zh.strings, entryId, locale: "zh" };
      en.strings = { ...en.strings, entryId, locale: "en" };
      await telemetry.write(siteTrafficDataset, [zh, en]);
      await closeAnalyticsPeriods(opened.database, telemetry, new Date("2026-06-15T12:00:00Z"));
      const entries = await opened.database.prepare(
        "select dimension_key, pageviews from analytics_rollups where grain = 'day' and dimension_type = 'entry' and period_start = '2026-06-14' order by dimension_key",
      ).all<{ dimension_key: string; pageviews: number }>();
      const locales = await opened.database.prepare(
        "select dimension_key, pageviews from analytics_rollups where grain = 'day' and dimension_type = 'locale' and period_start = '2026-06-14' order by dimension_key",
      ).all<{ dimension_key: string; pageviews: number }>();
      assert.deepEqual(entries.results.map((row) => [row.dimension_key, row.pageviews]), [[entryId, 2]]);
      assert.deepEqual(locales.results.map((row) => [row.dimension_key, row.pageviews]), [["en", 1], ["zh", 1]]);
    } finally {
      await telemetry.close();
      await opened.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("adds archived entry, language, and channel rows to the same keys inside the live window", async () => {
    const opened = await openDatabase();
    try {
      const site = await createCmsSiteService(opened.database).create(siteInput("entry-mix.example"));
      await writeAnalyticsSettings(opened.database, { siteId: site.id, consent: "exempt", timezone: "UTC" });
      const retained = firstRetainedLocalDay(new Date(), "UTC");
      const previous = previousLocalDay(retained);
      const entryId = "00000000-0000-4000-8000-0000000000ad";
      await insertRollup(opened.database, site.id, "day", previous, 7, 1, { sessions: 3, engagedSessions: 2, newVisitors: 4, engagementMs: 1000 });
      await insertRollup(opened.database, site.id, "day", previous, 4, 0, { dimension: "entry", key: entryId });
      await insertRollup(opened.database, site.id, "day", retained, 9, 0, { dimension: "entry", key: entryId });
      await insertRollup(opened.database, site.id, "day", previous, 3, 0, { dimension: "locale", key: "en" });
      await insertRollup(opened.database, site.id, "day", retained, 8, 0, { dimension: "locale", key: "en" });
      await insertRollup(opened.database, site.id, "day", previous, 5, 0, { dimension: "channel", key: "direct" });
      await insertRollup(opened.database, site.id, "day", retained, 9, 0, { dimension: "channel", key: "direct" });
      const telemetry: TelemetryEngine = {
        ...idleTelemetry(),
        async query(_dataset, query) {
          const group = query.groupBy?.[0];
          if (group === "entryId") return { rows: [{ entryId, pageviews: 2 }], sampled: false, accuracy: "exact" };
          if (group === "locale") return { rows: [{ locale: "en", pageviews: 1 }], sampled: false, accuracy: "exact" };
          if (group === "channel") return { rows: [{ channel: "direct", pageviews: 2 }], sampled: false, accuracy: "exact" };
          if (group) return { rows: [], sampled: false, accuracy: "exact" };
          return { rows: [{ ...(query.groupByDay ? { calendarDay: String(query.where?.find((item) => item.field === "timestamp" && item.op === "gte")?.value).slice(0, 10) } : {}), pageviews: 2, users: 1, sessions: 1, newVisitors: 0, engagementMs: 0, engagedSessions: 0 }], sampled: false, accuracy: "exact" };
        },
      };
      const report = await readAnalyticsOverview(opened.database, telemetry, { siteId: site.id, from: previous, to: retained });
      assert.equal(report.scope, "mixed");
      assert.equal(report.totals.pageviews, 9);
      assert.equal(report.totals.sessions, 4);
      assert.equal(report.totals.engagedSessions, 2);
      assert.equal(report.totals.newVisitors, 4);
      assert.equal(report.totals.engagementMs, 1000);
      assert.equal(report.totals.users, null);
      assert.equal(report.series.find((row) => row.day === previous)?.sessions, 3);
      assert.equal(report.series.find((row) => row.day === retained)?.sessions, 1);
      assert.deepEqual(report.pages, [{ key: entryId, pageviews: 6 }]);
      assert.deepEqual(report.locales, [{ key: "en", pageviews: 4 }]);
      assert.deepEqual(report.channels, [{ key: "direct", pageviews: 7 }]);
    } finally {
      await opened.close();
    }
  });

  it("lists one page row for both languages of an entry inside the live window", async () => {
    const opened = await openDatabase();
    const directory = await mkdtemp(join(tmpdir(), "sitenera-analytics-live-entry-"));
    const telemetry = await openDuckDBTelemetry(join(directory, "telemetry.duckdb"));
    try {
      const site = await createCmsSiteService(opened.database).create(siteInput("live-entry.example"));
      await writeAnalyticsSettings(opened.database, { siteId: site.id, consent: "exempt", timezone: "UTC" });
      const entryId = "00000000-0000-4000-8000-0000000000ac";
      const zh = traffic(site.id, new Date("2026-10-20T01:00:00Z"), "page_view", "live-zh", "/zh/pricing", 1);
      const en = traffic(site.id, new Date("2026-10-20T02:00:00Z"), "page_view", "live-en", "/pricing", 1);
      zh.strings = { ...zh.strings, entryId, locale: "zh" };
      en.strings = { ...en.strings, entryId, locale: "en" };
      await telemetry.write(siteTrafficDataset, [zh, en]);
      const report = await readAnalyticsOverview(opened.database, telemetry, { siteId: site.id, from: "2026-10-20", to: "2026-10-20" });
      assert.equal(report.scope, "telemetry");
      assert.equal(report.totals.pageviews, 2);
      assert.deepEqual(report.pages, [{ key: entryId, pageviews: 2 }]);
      assert.equal(report.locales.find((row) => row.key === "en")?.pageviews, 1);
      assert.equal(report.locales.find((row) => row.key === "zh")?.pageviews, 1);
      assert.equal(report.locales.length, 2);
    } finally {
      await telemetry.close();
      await opened.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("adds the same entry, language, and channel across closed days", async () => {
    const opened = await openDatabase();
    try {
      const site = await createCmsSiteService(opened.database).create(siteInput("closed-sum.example"));
      await writeAnalyticsSettings(opened.database, { siteId: site.id, consent: "exempt", timezone: "UTC" });
      const entryId = "00000000-0000-4000-8000-0000000000ae";
      await insertRollup(opened.database, site.id, "day", "2020-01-01", 1, 1);
      await insertRollup(opened.database, site.id, "day", "2020-01-02", 2, 1);
      await insertRollup(opened.database, site.id, "day", "2020-01-01", 4, 0, { dimension: "entry", key: entryId });
      await insertRollup(opened.database, site.id, "day", "2020-01-02", 5, 0, { dimension: "entry", key: entryId });
      await insertRollup(opened.database, site.id, "day", "2020-01-01", 1, 0, { dimension: "entry", key: "__other__" });
      await insertRollup(opened.database, site.id, "day", "2020-01-02", 2, 0, { dimension: "entry", key: "__other__" });
      await insertRollup(opened.database, site.id, "day", "2020-01-01", 2, 0, { dimension: "locale", key: "en" });
      await insertRollup(opened.database, site.id, "day", "2020-01-02", 6, 0, { dimension: "locale", key: "en" });
      await insertRollup(opened.database, site.id, "day", "2020-01-01", 3, 0, { dimension: "channel", key: "direct" });
      await insertRollup(opened.database, site.id, "day", "2020-01-02", 1, 0, { dimension: "channel", key: "direct" });
      const report = await readAnalyticsOverview(opened.database, idleTelemetry(), { siteId: site.id, from: "2020-01-01", to: "2020-01-02" });
      assert.equal(report.scope, "rollup");
      assert.equal(report.totals.pageviews, 3);
      assert.equal(report.totals.users, null);
      assert.deepEqual(report.pages, [
        { key: entryId, pageviews: 9 },
        { key: "__other__", pageviews: 3 },
      ]);
      assert.deepEqual(report.locales, [{ key: "en", pageviews: 8 }]);
      assert.deepEqual(report.channels, [{ key: "direct", pageviews: 4 }]);
    } finally {
      await opened.close();
    }
  });

  it("leaves older page, country, and device day rows out of the report", async () => {
    const opened = await openDatabase();
    try {
      const site = await createCmsSiteService(opened.database).create(siteInput("legacy-dimensions.example"));
      await writeAnalyticsSettings(opened.database, { siteId: site.id, consent: "exempt", timezone: "UTC" });
      const entryId = "00000000-0000-4000-8000-0000000000af";
      await insertRollup(opened.database, site.id, "day", "2020-01-03", 6, 1);
      await insertRollup(opened.database, site.id, "month", "2020-01", 100, 1);
      await insertRollup(opened.database, site.id, "day", "2020-01-03", 6, 0, { dimension: "page", key: "/old" });
      await insertRollup(opened.database, site.id, "day", "2020-01-03", 6, 0, { dimension: "country", key: "US" });
      await insertRollup(opened.database, site.id, "day", "2020-01-03", 6, 0, { dimension: "device", key: "desktop" });
      await insertRollup(opened.database, site.id, "day", "2020-01-03", 2, 0, { dimension: "entry", key: entryId });
      const report = await readAnalyticsOverview(opened.database, idleTelemetry(), { siteId: site.id, from: "2020-01-03", to: "2020-01-03" });
      assert.equal(report.scope, "rollup");
      assert.equal(report.totals.pageviews, 6);
      assert.deepEqual(report.pages, [{ key: entryId, pageviews: 2 }]);
      assert.deepEqual(report.countries, []);
      assert.deepEqual(report.devices, []);
      const stored = await opened.database.prepare(
        "select count(*) as rows from analytics_rollups where dimension_type in ('page', 'country', 'device')",
      ).first<{ rows: number }>();
      assert.equal(Number(stored?.rows ?? 0), 3);
    } finally {
      await opened.close();
    }
  });

  it("deletes month rows on close and keeps an older page day row", async () => {
    const opened = await openDatabase();
    const directory = await mkdtemp(join(tmpdir(), "sitenera-analytics-legacy-close-"));
    const telemetry = await openDuckDBTelemetry(join(directory, "telemetry.duckdb"));
    try {
      const site = await createCmsSiteService(opened.database).create(siteInput("legacy-close.example"));
      await writeAnalyticsSettings(opened.database, { siteId: site.id, consent: "exempt", timezone: "UTC" });
      await insertRollup(opened.database, site.id, "month", "2026-06", 11, 1);
      await insertRollup(opened.database, site.id, "total", "2026-06-14", 11, 1);
      await insertRollup(opened.database, site.id, "day", "2026-06-14", 6, 0, { dimension: "page", key: "/old" });
      await telemetry.write(siteTrafficDataset, [
        traffic(site.id, new Date("2026-06-14T01:00:00Z"), "page_view", "legacy-view", "/pricing", 1),
      ]);
      await closeAnalyticsPeriods(opened.database, telemetry, new Date("2026-06-16T12:00:00Z"));
      const month = await opened.database.prepare(
        "select count(*) as rows from analytics_rollups where grain = 'month'",
      ).first<{ rows: number }>();
      const total = await opened.database.prepare(
        "select count(*) as rows from analytics_rollups where grain = 'total'",
      ).first<{ rows: number }>();
      const page = await opened.database.prepare(
        "select dimension_key, pageviews from analytics_rollups where grain = 'day' and dimension_type = 'page' and period_start = '2026-06-14'",
      ).all<{ dimension_key: string; pageviews: number }>();
      const entry = await opened.database.prepare(
        "select dimension_key, pageviews from analytics_rollups where grain = 'day' and dimension_type = 'entry' and period_start = '2026-06-14'",
      ).all<{ dimension_key: string; pageviews: number }>();
      assert.equal(Number(month?.rows ?? 0), 0);
      assert.equal(Number(total?.rows ?? 0), 0);
      assert.deepEqual(page.results.map((row) => [row.dimension_key, row.pageviews]), [["/old", 6]]);
      assert.deepEqual(entry.results.map((row) => [row.dimension_key, row.pageviews]), [["__other__", 1]]);
    } finally {
      await telemetry.close();
      await opened.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("repairs inflated finalized sessions only when retained page views can rebuild the day", async () => {
    const opened = await openDatabase();
    const directory = await mkdtemp(join(tmpdir(), "sitenera-analytics-repair-"));
    const telemetry = await openDuckDBTelemetry(join(directory, "telemetry.duckdb"));
    try {
      const site = await createCmsSiteService(opened.database).create(siteInput("repair.example"));
      await writeAnalyticsSettings(opened.database, { siteId: site.id, consent: "exempt", timezone: "UTC" });
      await insertRollup(opened.database, site.id, "day", "2026-06-14", 4, 3, { sessions: 8, sampled: 1 });
      await insertRollup(opened.database, site.id, "day", "2026-06-15", 5, 4, { sessions: 10, sampled: 1 });
      await telemetry.write(siteTrafficDataset, [
        traffic(site.id, new Date("2026-06-14T01:00:00Z"), "page_view", "repair-view", "/pricing", 1),
      ]);
      await closeAnalyticsPeriods(opened.database, telemetry, new Date("2026-06-16T12:00:00Z"));
      assert.equal((await rollupRow(opened.database, site.id, "2026-06-14"))?.sessions, 1);
      assert.equal((await rollupRow(opened.database, site.id, "2026-06-15"))?.sessions, 10);
      await closeAnalyticsPeriods(opened.database, idleTelemetry(), new Date("2026-06-16T13:00:00Z"));
      assert.equal((await rollupRow(opened.database, site.id, "2026-06-14"))?.pageviews, 1);
    } finally {
      await telemetry.close();
      await opened.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("does not count a conversion as a pageview when the day closes", async () => {
    const opened = await openDatabase();
    const directory = await mkdtemp(join(tmpdir(), "sitenera-analytics-conversion-"));
    const telemetry = await openDuckDBTelemetry(join(directory, "telemetry.duckdb"));
    try {
      const site = await createCmsSiteService(opened.database).create(siteInput("conversion-close.example"));
      await writeAnalyticsSettings(opened.database, { siteId: site.id, consent: "exempt", timezone: "UTC" });
      const view = traffic(site.id, new Date("2026-06-14T01:00:00Z"), "page_view", "conv-view", "/pricing", 1);
      const conversion = traffic(site.id, new Date("2026-06-14T01:05:00Z"), "conversion", "conv-event", "/pricing", 1);
      conversion.strings = { ...conversion.strings, action: "contact" };
      await telemetry.write(siteTrafficDataset, [view, conversion]);
      await closeAnalyticsPeriods(opened.database, telemetry, new Date("2026-06-16T12:00:00Z"));
      const day = await rollupRow(opened.database, site.id, "2026-06-14");
      const entry = await opened.database.prepare(
        "select dimension_key, pageviews from analytics_rollups where grain = 'day' and dimension_type = 'entry' and period_start = '2026-06-14'",
      ).all<{ dimension_key: string; pageviews: number }>();
      assert.equal(day?.pageviews, 1);
      assert.equal(day?.sessions, 1);
      assert.equal(day?.new_visitors, 1);
      assert.deepEqual(entry.results.map((row) => [row.dimension_key, row.pageviews]), [["__other__", 1]]);
    } finally {
      await telemetry.close();
      await opened.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("counts one pageview when two events share a pageview id", async () => {
    const opened = await openDatabase();
    const directory = await mkdtemp(join(tmpdir(), "sitenera-analytics-pageview-id-"));
    const telemetry = await openDuckDBTelemetry(join(directory, "telemetry.duckdb"));
    try {
      const site = await createCmsSiteService(opened.database).create(siteInput("pageview-id.example"));
      const entryId = "00000000-0000-4000-8000-0000000000b1";
      const first = traffic(site.id, new Date("2026-10-20T01:00:00Z"), "page_view", "pv-shared", "/pricing", 1);
      const repeat = traffic(site.id, new Date("2026-10-20T01:01:00Z"), "page_view", "pv-shared", "/pricing", 2);
      const second = traffic(site.id, new Date("2026-10-20T01:02:00Z"), "page_view", "pv-other", "/pricing", 1);
      for (const point of [first, repeat, second]) point.strings = { ...point.strings, entryId };
      await telemetry.write(siteTrafficDataset, [first, repeat, second]);
      const report = await readAnalyticsOverview(opened.database, telemetry, { siteId: site.id, from: "2026-10-20", to: "2026-10-20" });
      assert.equal(report.scope, "telemetry");
      assert.equal(report.totals.pageviews, 2);
      assert.equal(report.totals.sessions, 2);
      assert.deepEqual(report.pages, [{ key: entryId, pageviews: 2 }]);
    } finally {
      await telemetry.close();
      await opened.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("does not read a day that is already closed", async () => {
    const opened = await openDatabase();
    const directory = await mkdtemp(join(tmpdir(), "sitenera-analytics-closed-skip-"));
    const telemetry = await openDuckDBTelemetry(join(directory, "telemetry.duckdb"));
    let reads = 0;
    const database = new Proxy(opened.database, {
      get(target, prop, receiver) {
        if (prop !== "prepare") return Reflect.get(target, prop, receiver);
        return (sql: string) => {
          const statement = target.prepare(sql);
          if (!normalizedSql(sql).includes("select pageviews, sessions, final, totals_applied")) return statement;
          return new Proxy(statement, {
            get(inner, key, innerReceiver) {
              if (key !== "bind") return Reflect.get(inner, key, innerReceiver);
              return (...values: unknown[]) => {
                if (values[1] === "2026-06-14") reads += 1;
                return inner.bind(...values);
              };
            },
          });
        };
      },
    });
    try {
      const site = await createCmsSiteService(opened.database).create(siteInput("closed-skip.example"));
      await writeAnalyticsSettings(opened.database, { siteId: site.id, consent: "exempt", timezone: "UTC" });
      await insertRollup(opened.database, site.id, "day", "2026-06-14", 42, 1, { final: 1, totalsApplied: 1 });
      await telemetry.write(siteTrafficDataset, [
        traffic(site.id, new Date("2026-06-14T01:00:00Z"), "page_view", "closed-skip-view", "/pricing", 1),
      ]);
      await closeAnalyticsPeriods(database, telemetry, new Date("2026-06-16T12:00:00Z"));
      const day = await rollupRow(opened.database, site.id, "2026-06-14");
      const entry = await opened.database.prepare(
        "select count(*) as rows from analytics_rollups where grain = 'day' and dimension_type = 'entry' and period_start = '2026-06-14'",
      ).first<{ rows: number }>();
      const next = await opened.database.prepare(
        "select pageviews, final, totals_applied from analytics_rollups where grain = 'day' and dimension_type = 'site' and period_start = '2026-06-15'",
      ).first<{ pageviews: number; final: number; totals_applied: number }>();
      assert.equal(reads, 0);
      assert.equal(day?.pageviews, 42);
      assert.equal(Number(entry?.rows ?? 0), 0);
      assert.equal(next?.pageviews, 0);
      assert.equal(next?.final, 1);
      assert.equal(next?.totals_applied, 1);
    } finally {
      await telemetry.close();
      await opened.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("recomputes a day when only one close flag is set", async () => {
    const opened = await openDatabase();
    const directory = await mkdtemp(join(tmpdir(), "sitenera-analytics-one-flag-"));
    const telemetry = await openDuckDBTelemetry(join(directory, "telemetry.duckdb"));
    try {
      const site = await createCmsSiteService(opened.database).create(siteInput("one-flag.example"));
      await writeAnalyticsSettings(opened.database, { siteId: site.id, consent: "exempt", timezone: "UTC" });
      await insertRollup(opened.database, site.id, "day", "2026-06-14", 42, 1, { final: 1, totalsApplied: 0 });
      await insertRollup(opened.database, site.id, "day", "2026-06-14", 42, 0, { dimension: "entry", key: "00000000-0000-4000-8000-0000000000b3" });
      await insertRollup(opened.database, site.id, "day", "2026-06-14", 9, 0, { dimension: "locale", key: "zz" });
      await insertRollup(opened.database, site.id, "day", "2026-06-14", 8, 0, { dimension: "channel", key: "email" });
      await telemetry.write(siteTrafficDataset, [
        traffic(site.id, new Date("2026-06-14T01:00:00Z"), "page_view", "one-flag-view", "/pricing", 1),
      ]);
      await closeAnalyticsPeriods(opened.database, telemetry, new Date("2026-06-16T12:00:00Z"));
      const day = await opened.database.prepare(
        "select pageviews, final, totals_applied from analytics_rollups where grain = 'day' and dimension_type = 'site' and period_start = '2026-06-14'",
      ).first<{ pageviews: number; final: number; totals_applied: number }>();
      const entry = await opened.database.prepare(
        "select dimension_key, pageviews from analytics_rollups where grain = 'day' and dimension_type = 'entry' and period_start = '2026-06-14'",
      ).all<{ dimension_key: string; pageviews: number }>();
      assert.equal(day?.pageviews, 1);
      assert.equal(day?.final, 1);
      assert.equal(day?.totals_applied, 1);
      const locale = await opened.database.prepare(
        "select dimension_key, pageviews from analytics_rollups where grain = 'day' and dimension_type = 'locale' and period_start = '2026-06-14'",
      ).all<{ dimension_key: string; pageviews: number }>();
      const channel = await opened.database.prepare(
        "select dimension_key, pageviews from analytics_rollups where grain = 'day' and dimension_type = 'channel' and period_start = '2026-06-14'",
      ).all<{ dimension_key: string; pageviews: number }>();
      assert.deepEqual(entry.results.map((row) => [row.dimension_key, row.pageviews]), [["__other__", 1]]);
      assert.deepEqual(locale.results.map((row) => [row.dimension_key, row.pageviews]), [["unknown", 1]]);
      assert.deepEqual(channel.results.map((row) => [row.dimension_key, row.pageviews]), [["direct", 1]]);
    } finally {
      await telemetry.close();
      await opened.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("marks an archived range sampled when any site day is sampled", async () => {
    const opened = await openDatabase();
    try {
      const site = await createCmsSiteService(opened.database).create(siteInput("sampled-range.example"));
      await writeAnalyticsSettings(opened.database, { siteId: site.id, consent: "exempt", timezone: "UTC" });
      await insertRollup(opened.database, site.id, "day", "2020-03-01", 2, 1);
      await insertRollup(opened.database, site.id, "day", "2020-03-02", 3, 1, { sampled: 1 });
      await insertRollup(opened.database, site.id, "day", "2020-03-01", 2, 0, { dimension: "locale", key: "en", sampled: 1 });
      const both = await readAnalyticsOverview(opened.database, idleTelemetry(), { siteId: site.id, from: "2020-03-01", to: "2020-03-02" });
      const quiet = await readAnalyticsOverview(opened.database, idleTelemetry(), { siteId: site.id, from: "2020-03-01", to: "2020-03-01" });
      assert.equal(both.scope, "rollup");
      assert.equal(both.sampled, true);
      assert.equal(both.totals.pageviews, 5);
      assert.equal(quiet.sampled, false);
      assert.equal(quiet.totals.pageviews, 2);
    } finally {
      await opened.close();
    }
  });

  it("marks a cross-window range sampled from a site day or a live query", async () => {
    const opened = await openDatabase();
    try {
      const site = await createCmsSiteService(opened.database).create(siteInput("mixed-sampled.example"));
      await writeAnalyticsSettings(opened.database, { siteId: site.id, consent: "exempt", timezone: "UTC" });
      const retained = firstRetainedLocalDay(new Date(), "UTC");
      const previous = previousLocalDay(retained);
      const quiet: TelemetryEngine = {
        ...idleTelemetry(),
        async query() {
          return { rows: [{ pageviews: 3, users: 1, sessions: 1, newVisitors: 0, engagementMs: 0, engagedSessions: 0 }], sampled: false, accuracy: "exact" };
        },
      };
      const liveLocale: TelemetryEngine = {
        ...idleTelemetry(),
        async query(_dataset, query) {
          const sampled = query.groupBy?.includes("locale") === true;
          return { rows: [{ pageviews: 3, users: 1, sessions: 1, newVisitors: 0, engagementMs: 0, engagedSessions: 0, locale: "en" }], sampled, accuracy: sampled ? "estimated" : "exact" };
        },
      };
      await insertRollup(opened.database, site.id, "day", previous, 4, 1);
      await insertRollup(opened.database, site.id, "day", previous, 4, 0, { dimension: "locale", key: "en", sampled: 1 });
      const plain = await readAnalyticsOverview(opened.database, quiet, { siteId: site.id, from: previous, to: retained });
      assert.equal(plain.scope, "mixed");
      assert.equal(plain.sampled, false);
      assert.equal(plain.totals.pageviews, 7);
      await insertRollup(opened.database, site.id, "day", previous, 4, 1, { sampled: 1 });
      const fromSite = await readAnalyticsOverview(opened.database, quiet, { siteId: site.id, from: previous, to: retained });
      assert.equal(fromSite.sampled, true);
      assert.equal(fromSite.totals.pageviews, 7);
      await insertRollup(opened.database, site.id, "day", previous, 4, 1);
      const fromLive = await readAnalyticsOverview(opened.database, liveLocale, { siteId: site.id, from: previous, to: retained });
      assert.equal(fromLive.sampled, true);
      assert.equal(fromLive.totals.pageviews, 7);
    } finally {
      await opened.close();
    }
  });

  it("uses daily sample counts for both the trend and traffic totals", async () => {
    const opened = await openDatabase();
    try {
      const site = await createCmsSiteService(opened.database).create(siteInput("sampled-traffic.example"));
      const day = localDay(new Date(), "UTC");
      const previous = previousLocalDay(day);
      const closed = previousLocalDay(previous);
      const closedRange = { start: `${closed} 00:00:00`, end: `${previous} 00:00:00` };
      const entryId = "00000000-0000-4000-8000-0000000000ad";
      const telemetry: TelemetryEngine = {
        ...idleTelemetry(),
        async query(_dataset, query) {
          const dimension = query.groupBy?.[0];
          const key = dimension === "entryId" ? entryId : dimension === "channel" ? "direct" : dimension === "locale" ? "en" : undefined;
          if (dimension && key) {
            const excludesClosed = query.excludeTimeRanges?.some((range) =>
              range.start === closedRange.start && range.end === closedRange.end);
            return { rows: [{ [dimension]: key, pageviews: excludesClosed ? 4 : 9 }], sampled: true, accuracy: "estimated" };
          }
          if (query.select.some((item) => item.alias === "engagementMs")) {
            const rows = query.groupByDay
              ? [{ calendarDay: closed, engagementMs: 600 }, { calendarDay: day, engagementMs: 200 }]
              : [{ engagementMs: 800 }];
            return { rows, sampled: false, accuracy: "exact" };
          }
          const traffic = query.select.some((item) => item.alias === "sessions");
          const rows = !traffic ? [] : query.groupByDay
            ? [{ calendarDay: day, pageviews: 8, sessions: 5, users: 4, newVisitors: 1 }]
            : [{ pageviews: 12, sessions: 7, users: 4, newVisitors: 4 }];
          return { rows, sampled: traffic, accuracy: "estimated" };
        },
      };
      await insertRollup(opened.database, site.id, "day", previous, 300, 100, { sessions: 500, sampled: 1 });
      const report = await readAnalyticsOverview(opened.database, telemetry, { siteId: site.id, from: previous, to: day });
      assert.equal(report.cumulative, false);
      assert.match(report.note ?? "", /gaps in sampled traffic/);
      assert.equal(report.totals.pageviews, 8);
      assert.equal(report.totals.sessions, 5);
      assert.equal(report.totals.newVisitors, 1);
      assert.deepEqual(report.series[1], { day, pageviews: 8, sessions: 5, users: 4 });
      assert.equal(report.quality.bounceRate, null);
      assert.equal(report.comparison, null);

      const open = previousLocalDay(closed);
      await insertRollup(opened.database, site.id, "day", closed, 10, 6, { sessions: 7, engagementMs: 1000, newVisitors: 3 });
      await insertRollup(opened.database, site.id, "day", closed, 5, 0, { dimension: "entry", key: entryId });
      await insertRollup(opened.database, site.id, "day", closed, 5, 0, { dimension: "channel", key: "direct" });
      await insertRollup(opened.database, site.id, "day", closed, 5, 0, { dimension: "locale", key: "en" });
      await insertRollup(opened.database, site.id, "day", open, 20, 15, { sessions: 16, final: 0 });
      await insertRollup(opened.database, site.id, "day", day, 50, 30, { sessions: 32 });
      const supplemented = await readAnalyticsOverview(opened.database, telemetry, { siteId: site.id, from: open, to: day });
      assert.equal(supplemented.cumulative, true);
      assert.match(supplemented.note ?? "", /use saved daily totals/);
      assert.equal(supplemented.totals.pageviews, 18);
      assert.equal(supplemented.totals.sessions, 12);
      assert.equal(supplemented.totals.users, null);
      assert.equal(supplemented.totals.engagementMs, 1200);
      assert.equal(supplemented.totals.newVisitors, 4);
      assert.deepEqual(supplemented.pages, [{ key: entryId, pageviews: 9 }]);
      assert.deepEqual(supplemented.channels, [{ key: "direct", pageviews: 9 }]);
      assert.deepEqual(supplemented.locales, [{ key: "en", pageviews: 9 }]);
      assert.deepEqual(supplemented.series.map(({ pageviews, sessions, users }) => [pageviews, sessions, users]), [
        [0, 0, 0], [10, 7, 6], [0, 0, 0], [8, 5, 4],
      ]);
      assert.equal(supplemented.comparison, null);
    } finally {
      await opened.close();
    }
  });

  it("keeps visitor metrics and comparisons when only the engagement query fails", async () => {
    const opened = await openDatabase();
    try {
      const site = await createCmsSiteService(opened.database).create(siteInput("engagement-report-failure.example"));
      const day = localDay(new Date(), "UTC");
      const telemetry: TelemetryEngine = {
        ...idleTelemetry(),
        async query(_dataset, query) {
          const engagement = query.select.some((item) => item.alias === "engagementMs");
          if (engagement) {
            return { rows: [], sampled: false, accuracy: "exact", unavailable: "Telemetry query failed" };
          }
          return {
            rows: [{ calendarDay: day, pageviews: 8, sessions: 5, users: 4, newVisitors: 1 }],
            sampled: false,
            accuracy: "exact",
          };
        },
      };
      const report = await readAnalyticsOverview(opened.database, telemetry, { siteId: site.id, from: day, to: day });
      assert.equal(report.totals.users, 4);
      assert.equal(report.totals.engagementMs, null);
      assert.equal(report.usersAvailable, true);
      assert.equal(report.comparison?.users, 4);
      assert.match(report.note ?? "", /Telemetry query failed/);
    } finally {
      await opened.close();
    }
  });

  it("omits the sampled comparison without dropping the exact comparison", async () => {
    const opened = await openDatabase();
    try {
      const site = await createCmsSiteService(opened.database).create(siteInput("compared-sampled.example"));
      await writeAnalyticsSettings(opened.database, { siteId: site.id, consent: "exempt", timezone: "UTC" });
      await insertRollup(opened.database, site.id, "day", "2020-04-01", 2, 1);
      await insertRollup(opened.database, site.id, "day", "2020-03-31", 1, 1);
      await insertRollup(opened.database, site.id, "day", "2019-04-01", 9, 1, { sampled: 1 });
      const fromYear = await readAnalyticsOverview(opened.database, idleTelemetry(), { siteId: site.id, from: "2020-04-01", to: "2020-04-01" });
      assert.equal(fromYear.scope, "rollup");
      assert.equal(fromYear.sampled, false);
      assert.equal(fromYear.totals.pageviews, 2);
      assert.equal(fromYear.comparison?.pageviews, 1);
      assert.equal(fromYear.yearAgo, null);
      await insertRollup(opened.database, site.id, "day", "2019-04-01", 9, 1);
      await insertRollup(opened.database, site.id, "day", "2020-03-31", 1, 1, { sampled: 1 });
      const fromPrevious = await readAnalyticsOverview(opened.database, idleTelemetry(), { siteId: site.id, from: "2020-04-01", to: "2020-04-01" });
      assert.equal(fromPrevious.sampled, false);
      assert.equal(fromPrevious.comparison, null);
      assert.equal(fromPrevious.yearAgo?.pageviews, 9);
      await insertRollup(opened.database, site.id, "day", "2020-03-31", 1, 1);
      const quiet = await readAnalyticsOverview(opened.database, idleTelemetry(), { siteId: site.id, from: "2020-04-01", to: "2020-04-01" });
      assert.equal(quiet.sampled, false);
      assert.equal(quiet.totals.pageviews, 2);
    } finally {
      await opened.close();
    }
  });

  it("reads the collapsed leap-day year as one day", async () => {
    const opened = await openDatabase();
    try {
      const site = await createCmsSiteService(opened.database).create(siteInput("leap-year.example"));
      await writeAnalyticsSettings(opened.database, { siteId: site.id, consent: "exempt", timezone: "UTC" });
      await insertRollup(opened.database, site.id, "day", "2024-02-28", 1, 1);
      await insertRollup(opened.database, site.id, "day", "2024-02-29", 2, 1);
      await insertRollup(opened.database, site.id, "day", "2023-02-27", 4, 1);
      await insertRollup(opened.database, site.id, "day", "2023-02-28", 6, 5);
      const report = await readAnalyticsOverview(opened.database, idleTelemetry(), { siteId: site.id, from: "2024-02-28", to: "2024-02-29" });
      assert.equal(report.scope, "rollup");
      assert.equal(report.totals.pageviews, 3);
      assert.equal(report.totals.users, null);
      assert.equal(report.yearAgo?.from, "2023-02-28");
      assert.equal(report.yearAgo?.to, "2023-02-28");
      assert.equal(report.yearAgo?.pageviews, 6);
      assert.equal(report.yearAgo?.users, 5);
      assert.equal(report.comparison, null);
    } finally {
      await opened.close();
    }
  });

  it("keeps every archived entry after the daily rows are added", async () => {
    const opened = await openDatabase();
    try {
      const site = await createCmsSiteService(opened.database).create(siteInput("archived-cap.example"));
      await writeAnalyticsSettings(opened.database, { siteId: site.id, consent: "exempt", timezone: "UTC" });
      await insertRollup(opened.database, site.id, "day", "2020-05-01", 200, 1);
      const keys = Array.from({ length: 101 }, (_, index) => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`);
      for (const [index, key] of keys.entries()) {
        await insertRollup(opened.database, site.id, "day", "2020-05-01", 101 - index, 0, { dimension: "entry", key });
      }
      await insertRollup(opened.database, site.id, "day", "2020-05-01", 2, 0, { dimension: "entry", key: "__other__" });
      const report = await readAnalyticsOverview(opened.database, idleTelemetry(), { siteId: site.id, from: "2020-05-01", to: "2020-05-01" });
      const named = report.pages.filter((row) => row.key !== "__other__");
      assert.equal(report.scope, "rollup");
      assert.equal(named.length, 101);
      assert.equal(named[0]?.key, keys[0]);
      assert.equal(named[0]?.pageviews, 101);
      assert.equal(named.find((row) => row.key === keys[100])?.pageviews, 1);
      assert.equal(report.pages.at(-1)?.key, "__other__");
      assert.equal(report.pages.at(-1)?.pageviews, 2);
    } finally {
      await opened.close();
    }
  });

  it("folds the 21st archived language and channel after the daily rows are added", async () => {
    const opened = await openDatabase();
    try {
      const site = await createCmsSiteService(opened.database).create(siteInput("archived-locale-cap.example"));
      await writeAnalyticsSettings(opened.database, { siteId: site.id, consent: "exempt", timezone: "UTC" });
      await insertRollup(opened.database, site.id, "day", "2020-05-02", 40, 1);
      const locales = Array.from({ length: 21 }, (_, index) => `l${String(index).padStart(2, "0")}`);
      const channels = Array.from({ length: 21 }, (_, index) => `c${String(index).padStart(2, "0")}`);
      for (const [index, key] of locales.entries()) {
        await insertRollup(opened.database, site.id, "day", "2020-05-02", 21 - index, 0, { dimension: "locale", key });
      }
      for (const [index, key] of channels.entries()) {
        await insertRollup(opened.database, site.id, "day", "2020-05-02", 21 - index, 0, { dimension: "channel", key });
      }
      await insertRollup(opened.database, site.id, "day", "2020-05-02", 2, 0, { dimension: "locale", key: "__other__" });
      await insertRollup(opened.database, site.id, "day", "2020-05-02", 4, 0, { dimension: "channel", key: "__other__" });
      const report = await readAnalyticsOverview(opened.database, idleTelemetry(), { siteId: site.id, from: "2020-05-02", to: "2020-05-02" });
      const namedLocales = report.locales.filter((row) => row.key !== "__other__");
      const namedChannels = report.channels.filter((row) => row.key !== "__other__");
      assert.equal(namedLocales.length, 20);
      assert.equal(namedChannels.length, 20);
      assert.equal(namedLocales[0]?.key, "l00");
      assert.equal(namedLocales[0]?.pageviews, 21);
      assert.equal(namedChannels[0]?.key, "c00");
      assert.equal(namedChannels[0]?.pageviews, 21);
      assert.equal(namedLocales.some((row) => row.key === "l20"), false);
      assert.equal(namedChannels.some((row) => row.key === "c20"), false);
      assert.equal(report.locales.at(-1)?.pageviews, 3);
      assert.equal(report.channels.at(-1)?.pageviews, 5);
    } finally {
      await opened.close();
    }
  });

  it("keeps the current timezone for a dimension and drops the other zone's keys", async () => {
    const opened = await openDatabase();
    try {
      const site = await createCmsSiteService(opened.database).create(siteInput("zone-keys.example"));
      await writeAnalyticsSettings(opened.database, { siteId: site.id, consent: "exempt", timezone: "UTC" });
      await insertRollup(opened.database, site.id, "day", "2020-03-06", 4, 1);
      await insertRollup(opened.database, site.id, "day", "2020-03-06", 100, 1, { timezone: "America/New_York" });
      await insertRollup(opened.database, site.id, "day", "2020-03-06", 4, 0, { dimension: "entry", key: "/home" });
      await insertRollup(opened.database, site.id, "day", "2020-03-06", 100, 0, { timezone: "America/New_York", dimension: "entry", key: "/foreign" });
      await insertRollup(opened.database, site.id, "day", "2020-03-06", 4, 0, { dimension: "locale", key: "en" });
      await insertRollup(opened.database, site.id, "day", "2020-03-06", 100, 0, { timezone: "America/New_York", dimension: "locale", key: "fr" });
      await insertRollup(opened.database, site.id, "day", "2020-03-06", 4, 0, { dimension: "channel", key: "direct" });
      await insertRollup(opened.database, site.id, "day", "2020-03-06", 100, 0, { timezone: "America/New_York", dimension: "channel", key: "email" });
      const report = await readAnalyticsOverview(opened.database, idleTelemetry(), { siteId: site.id, from: "2020-03-06", to: "2020-03-06" });
      assert.equal(report.totals.pageviews, 4);
      assert.deepEqual(report.pages, [{ key: "/home", pageviews: 4 }]);
      assert.deepEqual(report.locales, [{ key: "en", pageviews: 4 }]);
      assert.deepEqual(report.channels, [{ key: "direct", pageviews: 4 }]);
    } finally {
      await opened.close();
    }
  });

  it("adds sessions, engaged sessions, new visitors, and engagement across closed days", async () => {
    const opened = await openDatabase();
    try {
      const site = await createCmsSiteService(opened.database).create(siteInput("closed-sessions.example"));
      await writeAnalyticsSettings(opened.database, { siteId: site.id, consent: "exempt", timezone: "UTC" });
      await insertRollup(opened.database, site.id, "day", "2020-01-08", 1, 1, { sessions: 1, newVisitors: 2 });
      await insertRollup(opened.database, site.id, "day", "2020-01-09", 1, 1, { sessions: 3, newVisitors: 4 });
      await insertRollup(opened.database, site.id, "day", "2020-01-10", 1, 5, { sessions: 2, engagedSessions: 1, newVisitors: 1, engagementMs: 1000 });
      await insertRollup(opened.database, site.id, "day", "2020-01-11", 3, 7, { sessions: 4, engagedSessions: 2, newVisitors: 0, engagementMs: 500 });
      await insertRollup(opened.database, site.id, "day", "2019-01-10", 6, 9, { sessions: 8, newVisitors: 1 });
      await insertRollup(opened.database, site.id, "day", "2019-01-11", 2, 3, { sessions: 1, newVisitors: 1 });
      const report = await readAnalyticsOverview(opened.database, idleTelemetry(), { siteId: site.id, from: "2020-01-10", to: "2020-01-11" });
      assert.equal(report.scope, "rollup");
      assert.equal(report.totals.pageviews, 4);
      assert.equal(report.totals.sessions, 6);
      assert.equal(report.totals.engagedSessions, 3);
      assert.equal(report.totals.newVisitors, 1);
      assert.equal(report.totals.engagementMs, 1500);
      assert.equal(report.totals.users, null);
      assert.equal(report.quality.pagesPerSession, 0.7);
      assert.equal(report.quality.pagesPerUser, null);
      assert.equal(report.series.find((row) => row.day === "2020-01-10")?.sessions, 2);
      assert.equal(report.series.find((row) => row.day === "2020-01-11")?.sessions, 4);
      assert.equal(report.series.find((row) => row.day === "2020-01-10")?.users, 5);
      assert.equal(report.series.find((row) => row.day === "2020-01-11")?.users, 7);
      assert.equal(report.weekday.sessions, 2);
      assert.equal(report.weekday.pageviews, 1);
      assert.equal(report.weekend.sessions, 4);
      assert.equal(report.weekend.pageviews, 3);
      assert.deepEqual(report.weeks, [{ key: "2020-01-06", pageviews: 4, sessions: 6 }]);
      assert.deepEqual(report.months, [{ key: "2020-01", pageviews: 4, sessions: 6 }]);
      assert.equal(report.comparison?.from, "2020-01-08");
      assert.equal(report.comparison?.to, "2020-01-09");
      assert.equal(report.comparison?.pageviews, 2);
      assert.equal(report.comparison?.sessions, 4);
      assert.equal(report.comparison?.newVisitors, 6);
      assert.equal(report.comparison?.users, null);
      assert.equal(report.yearAgo?.from, "2019-01-10");
      assert.equal(report.yearAgo?.to, "2019-01-11");
      assert.equal(report.yearAgo?.pageviews, 8);
      assert.equal(report.yearAgo?.sessions, 9);
      assert.equal(report.yearAgo?.newVisitors, 2);
      assert.equal(report.yearAgo?.users, null);
    } finally {
      await opened.close();
    }
  });

  it("keeps a week together across the new year and starts the next week on Monday", async () => {
    const opened = await openDatabase();
    try {
      const site = await createCmsSiteService(opened.database).create(siteInput("year-week.example"));
      await writeAnalyticsSettings(opened.database, { siteId: site.id, consent: "exempt", timezone: "UTC" });
      await insertRollup(opened.database, site.id, "day", "2020-12-31", 1, 1, { sessions: 2 });
      await insertRollup(opened.database, site.id, "day", "2021-01-01", 3, 1, { sessions: 4 });
      await insertRollup(opened.database, site.id, "day", "2021-01-03", 1, 1, { sessions: 1 });
      await insertRollup(opened.database, site.id, "day", "2021-01-04", 5, 1, { sessions: 5 });
      const report = await readAnalyticsOverview(opened.database, idleTelemetry(), { siteId: site.id, from: "2020-12-31", to: "2021-01-04" });
      assert.deepEqual(report.weeks, [
        { key: "2020-12-28", pageviews: 5, sessions: 7 },
        { key: "2021-01-04", pageviews: 5, sessions: 5 },
      ]);
      assert.deepEqual(report.months, [
        { key: "2020-12", pageviews: 1, sessions: 2 },
        { key: "2021-01", pageviews: 9, sessions: 10 },
      ]);
      assert.equal(report.weekday.pageviews, 9);
      assert.equal(report.weekday.sessions, 11);
      assert.equal(report.weekend.pageviews, 1);
      assert.equal(report.weekend.sessions, 1);
    } finally {
      await opened.close();
    }
  });

  it("subtracts new visitors from distinct visitors on one closed day", async () => {
    const opened = await openDatabase();
    try {
      const site = await createCmsSiteService(opened.database).create(siteInput("returning.example"));
      await writeAnalyticsSettings(opened.database, { siteId: site.id, consent: "exempt", timezone: "UTC" });
      await insertRollup(opened.database, site.id, "day", "2020-02-04", 4, 5, { sessions: 2, newVisitors: 3, engagedSessions: 1, engagementMs: 100 });
      await insertRollup(opened.database, site.id, "day", "2020-02-04", 100, 0, { dimension: "locale", key: "en", newVisitors: 100 });
      const report = await readAnalyticsOverview(opened.database, idleTelemetry(), { siteId: site.id, from: "2020-02-04", to: "2020-02-04" });
      assert.equal(report.totals.users, 5);
      assert.equal(report.totals.newVisitors, 3);
      assert.equal(report.totals.sessions, 2);
      assert.equal(report.totals.engagedSessions, 1);
      assert.equal(report.totals.engagementMs, 100);
      assert.equal(report.quality.returningVisitors, 2);
      assert.equal(report.quality.pagesPerSession, 2);
      assert.equal(report.quality.pagesPerUser, 0.8);
      await insertRollup(opened.database, site.id, "day", "2020-02-05", 1, 5, { newVisitors: 8 });
      const floored = await readAnalyticsOverview(opened.database, idleTelemetry(), { siteId: site.id, from: "2020-02-05", to: "2020-02-05" });
      assert.equal(floored.totals.users, 5);
      assert.equal(floored.totals.newVisitors, 8);
      assert.equal(floored.quality.returningVisitors, 0);
    } finally {
      await opened.close();
    }
  });

  it("hides distinct visitors when the closed day does not have the users flag", async () => {
    const opened = await openDatabase();
    try {
      const site = await createCmsSiteService(opened.database).create(siteInput("closed-users-flag.example"));
      await writeAnalyticsSettings(opened.database, { siteId: site.id, consent: "exempt", timezone: "UTC" });
      await insertRollup(opened.database, site.id, "day", "2020-02-03", 4, 5, { usersAvailable: 0 });
      const report = await readAnalyticsOverview(opened.database, idleTelemetry(), { siteId: site.id, from: "2020-02-03", to: "2020-02-03" });
      assert.equal(report.scope, "rollup");
      assert.equal(report.totals.pageviews, 4);
      assert.equal(report.totals.users, null);
      assert.equal(report.usersAvailable, false);
      assert.equal(report.quality.returningVisitors, null);
      assert.equal(report.quality.pagesPerUser, null);
      assert.equal(report.series.find((row) => row.day === "2020-02-03")?.users, null);
    } finally {
      await opened.close();
    }
  });

  it("reads distinct visitors from a single closed day", async () => {
    const opened = await openDatabase();
    try {
      const site = await createCmsSiteService(opened.database).create(siteInput("closed-users.example"));
      await writeAnalyticsSettings(opened.database, { siteId: site.id, consent: "exempt", timezone: "UTC" });
      await insertRollup(opened.database, site.id, "day", "2020-02-02", 4, 5);
      const report = await readAnalyticsOverview(opened.database, idleTelemetry(), { siteId: site.id, from: "2020-02-02", to: "2020-02-02" });
      assert.equal(report.scope, "rollup");
      assert.equal(report.totals.pageviews, 4);
      assert.equal(report.totals.users, 5);
      assert.equal(report.usersAvailable, true);
      assert.equal(report.quality.returningVisitors, 5);
      assert.equal(report.quality.pagesPerUser, 0.8);
      assert.equal(report.series.find((row) => row.day === "2020-02-02")?.users, 5);
    } finally {
      await opened.close();
    }
  });

  it("keeps 20 referrers and campaigns after dropping no empty keys", async () => {
    const opened = await openDatabase();
    try {
      const site = await createCmsSiteService(opened.database).create(siteInput("referrers.example"));
      await writeAnalyticsSettings(opened.database, { siteId: site.id, consent: "exempt", timezone: "UTC" });
      const today = new Date().toISOString().slice(0, 10);
      const limits = new Map<string, number>();
      const telemetry: TelemetryEngine = {
        ...idleTelemetry(),
        async query(_dataset, query) {
          const group = query.groupBy?.[0];
          if (group === "referrerHost" || group === "campaign") {
            limits.set(group, query.limit ?? 0);
            return {
              rows: Array.from({ length: query.limit ?? 0 }, (_, index) => ({
                [group]: `${group}-${index}.example`,
                pageviews: 40 - index,
              })),
              sampled: false,
              accuracy: "exact" as const,
            };
          }
          if (query.groupBy?.length) return { rows: [], sampled: false, accuracy: "exact" as const };
          return { rows: [{ pageviews: 1, users: 1, sessions: 1, newVisitors: 0, engagementMs: 0, engagedSessions: 0 }], sampled: false, accuracy: "exact" as const };
        },
      };
      const report = await readAnalyticsOverview(opened.database, telemetry, { siteId: site.id, from: today, to: today });
      assert.equal(report.scope, "telemetry");
      assert.equal(limits.get("referrerHost"), 21);
      assert.equal(limits.get("campaign"), 21);
      assert.equal(report.referrers.length, 20);
      assert.equal(report.campaigns.length, 20);
      assert.equal(report.referrers.some((row) => row.key === "referrerHost-20.example"), false);
      assert.equal(report.campaigns.some((row) => row.key === "campaign-20.example"), false);
      assert.equal(report.referrers[0]?.key, "referrerHost-0.example");
      assert.equal(report.campaigns[0]?.key, "campaign-0.example");
    } finally {
      await opened.close();
    }
  });
});

function siteInput(host = "example.com") {
  return {
    defaultLocale: "en",
    supportedLocales: ["en"],
    defaultCurrency: "USD",
    domains: [
      { host, canonicalPolicy: "independent" as const, defaultLocale: "en" },
      { host: host === "example.com" ? "www.example.com" : `www.${host}`, canonicalPolicy: "independent" as const, defaultLocale: "en" },
    ],
    consent: {
      consentPolicy: { reference: "module.legal-pages", id: "privacy" },
      version: 4,
      maxAgeDays: 30,
    },
  };
}

function hit(siteId: string, extra: Readonly<{
  consent?: boolean;
  kind?: string;
  action?: string;
  source?: string;
  medium?: string;
  channel?: string;
  userAgent?: string;
  referrerHost?: string;
  country?: string;
  region?: string;
  engagementMs?: number;
  engaged?: number;
  nonce?: string;
  path?: string;
  pageSequence?: number;
  pageviewId?: string;
  sessionStartDay?: string;
  sessionStartedAt?: number;
  leave?: boolean;
  visitorCookie?: string;
}> = {}) {
  void siteId;
  return {
    host: "example.com",
    userAgent: extra.userAgent ?? "Mozilla/5.0",
    country: extra.country ?? "US",
    region: extra.region,
    preview: false,
    bot: false,
    cookies: {
      get(name: string) {
        if (name === analyticsConsentCookieName && extra.consent) return JSON.stringify({ v: 1, analytics: true });
        if (name === "wu_a") return extra.visitorCookie;
        return undefined;
      },
      set() {
        return undefined;
      },
    },
    body: {
      nonce: extra.nonce ?? "00000000-0000-4000-8000-000000000001",
      sessionId: "00000000-0000-4000-8000-000000000010",
      pageviewId: extra.pageviewId ?? "00000000-0000-4000-8000-000000000011",
      path: extra.path ?? "/pricing",
      pageSequence: extra.pageSequence ?? 1,
      engagementMs: extra.engagementMs ?? 0,
      engaged: extra.engaged ?? 0,
      source: extra.source ?? "",
      medium: extra.medium ?? "",
      campaign: "",
      referrerHost: extra.referrerHost ?? "",
      clickId: false,
      locale: "en",
      sessionStartDay: extra.sessionStartDay ?? "",
      sessionStartedAt: extra.sessionStartedAt ?? 0,
      channel: extra.channel ?? "",
      leave: extra.leave === true,
      ...(extra.kind ? { kind: extra.kind, action: extra.action ?? "" } : {}),
    },
  };
}

function withFlags(point: TelemetryPoint, flags: Readonly<{ engaged?: number; newVisitor?: number }>) {
  return { ...point, numbers: { ...point.numbers, ...flags } };
}

function traffic(
  siteId: string,
  timestamp: Date,
  event: string,
  pageviewId: string,
  path: string,
  pageSequence: number,
  sessionStartDay = timestamp.toISOString().slice(0, 10),
  sessionStartedAt = timestamp.getTime(),
  sessionId = "session",
): { -readonly [Key in keyof TelemetryPoint]: TelemetryPoint[Key] } {
  return {
    timestamp,
    index: siteId,
    strings: {
      event,
      pageviewId,
      path,
      entryId: "",
      visitorHash: "visitor",
      sessionId,
      channel: "direct",
    },
    numbers: {
      engagementMs: event === "engagement" ? 1000 : 0,
      pageSequence,
      newVisitor: pageSequence === 1 ? 1 : 0,
      engaged: event === "engagement" ? 1 : 0,
      sessionStartedAt,
      day: analyticsDayNumber(timestamp.toISOString().slice(0, 10)),
      sessionStartDay: analyticsDayNumber(sessionStartDay),
    },
  };
}

async function insertRollup(
  database: Database,
  siteId: string,
  grain: "day" | "month" | "total",
  period: string,
  pageviews: number,
  users: number,
  extra: Readonly<{ timezone?: string; dimension?: string; key?: string; final?: number; totalsApplied?: number; usersAvailable?: number; sampled?: number; updatedAt?: string; sessions?: number; engagedSessions?: number; newVisitors?: number; engagementMs?: number }> = {},
) {
  const now = extra.updatedAt ?? "2020-02-01T00:00:00.000Z";
  const timezone = extra.timezone ?? "UTC";
  const dimension = extra.dimension ?? "site";
  const key = extra.key ?? "";
  await database.prepare(
    "delete from analytics_rollups where grain = ? and period_start = ? and timezone = ? and dimension_type = ? and dimension_key = ?",
  ).bind(grain, period, timezone, dimension, key).run();
  await database.prepare(
    `insert into analytics_rollups (
      id, grain, period_start, timezone, dimension_type, dimension_key,
      pageviews, sessions, engaged_sessions, new_visitors, engagement_ms, unique_users,
      users_available, sampled, final, totals_applied, created_at, updated_at
    ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(
    crypto.randomUUID(),
    grain,
    period,
    timezone,
    dimension,
    key,
    pageviews,
    extra.sessions ?? 0,
    extra.engagedSessions ?? 0,
    extra.newVisitors ?? 0,
    extra.engagementMs ?? 0,
    users,
    extra.usersAvailable ?? 1,
    extra.sampled ?? 0,
    extra.final ?? 1,
    extra.totalsApplied ?? 1,
    now,
    now,
  ).run();
}

function idleTelemetry(): TelemetryEngine {
  return {
    kind: "duckdb",
    accuracy: "exact",
    async write() {
      return 0;
    },
    async query() {
      return { rows: [], sampled: false, accuracy: "exact" };
    },
    async maintain() {
      return { strategy: "application", deleted: 0 };
    },
    async deleteIndex() {
      return undefined;
    },
    async close() {
      return undefined;
    },
  };
}

function breakdownFailureTelemetry(): TelemetryEngine {
  return {
    ...idleTelemetry(),
    async query(_dataset, query) {
      if (query.groupBy?.length) return { rows: [], sampled: false, accuracy: "exact", unavailable: "Telemetry query failed" };
      return { rows: [{ pageviews: 4, users: 2, sessions: 1, newVisitors: 1, engagementMs: 0, engagedSessions: 0 }], sampled: false, accuracy: "exact" };
    },
  };
}

function platformLimitOnOlderLocaleTelemetry(): TelemetryEngine {
  return {
    ...idleTelemetry(),
    async query(_dataset, query) {
      const start = query.where?.find((item) => item.field === "timestamp" && item.op === "gte");
      const day = typeof start?.value === "string" ? start.value.slice(0, 10) : "";
      const group = query.groupBy?.[0];
      if (day === "2026-06-14" && group === "locale") {
        return { rows: [], sampled: false, accuracy: "estimated", unavailable: "Telemetry query failed", platformLimit: "Too many subrequests" };
      }
      if (group === "entryId") {
        return { rows: [{ entryId: "00000000-0000-4000-8000-0000000000c3", pageviews: 4 }], sampled: false, accuracy: "exact" };
      }
      if (group === "locale") return { rows: [{ locale: "en", pageviews: 4 }], sampled: false, accuracy: "exact" };
      if (group === "channel") return { rows: [{ channel: "direct", pageviews: 4 }], sampled: false, accuracy: "exact" };
      return { rows: [{ pageviews: 4, users: 2, sessions: 1, newVisitors: 1, engagementMs: 0, engagedSessions: 0 }], sampled: false, accuracy: "exact" };
    },
  };
}

function platformLimitOnLocaleTelemetry(): TelemetryEngine {
  return {
    ...idleTelemetry(),
    async query(_dataset, query) {
      const group = query.groupBy?.[0];
      if (group === "locale" || group === "channel") {
        return { rows: [], sampled: false, accuracy: "estimated", unavailable: "Telemetry query failed", platformLimit: "Too many subrequests" };
      }
      if (group === "entryId") {
        return { rows: [{ entryId: "00000000-0000-4000-8000-0000000000c2", pageviews: 4 }], sampled: false, accuracy: "exact" };
      }
      return { rows: [{ pageviews: 4, users: 2, sessions: 1, newVisitors: 1, engagementMs: 0, engagedSessions: 0 }], sampled: false, accuracy: "exact" };
    },
  };
}

function platformLimitOnEntryTotalTelemetry(): TelemetryEngine {
  let grouped = false;
  return {
    ...idleTelemetry(),
    async query(_dataset, query) {
      if (query.groupBy?.length) {
        grouped = true;
        return { rows: [{ entryId: "00000000-0000-4000-8000-0000000000c1", pageviews: 4 }], sampled: false, accuracy: "exact" };
      }
      if (grouped) {
        return { rows: [], sampled: false, accuracy: "estimated", unavailable: "Telemetry query failed", platformLimit: "Too many subrequests" };
      }
      return { rows: [{ pageviews: 4, users: 2, sessions: 1, newVisitors: 1, engagementMs: 0, engagedSessions: 0 }], sampled: false, accuracy: "exact" };
    },
  };
}

function platformLimitOnGroupedTelemetry(): TelemetryEngine {
  return {
    ...idleTelemetry(),
    async query(_dataset, query) {
      if (query.groupBy?.length) {
        return { rows: [], sampled: false, accuracy: "estimated", unavailable: "Telemetry query failed", platformLimit: "Too many subrequests" };
      }
      return { rows: [{ pageviews: 4, users: 2, sessions: 1, newVisitors: 1, engagementMs: 0, engagedSessions: 0 }], sampled: false, accuracy: "exact" };
    },
  };
}

function platformLimitTelemetry(): TelemetryEngine {
  return {
    ...idleTelemetry(),
    async query() {
      return { rows: [], sampled: false, accuracy: "estimated", unavailable: "Telemetry query failed", platformLimit: "Too many subrequests" };
    },
  };
}

function unavailableTelemetry(): TelemetryEngine {
  return {
    ...idleTelemetry(),
    kind: "cloudflare",
    accuracy: "estimated",
    async query() {
      return { rows: [], sampled: false, accuracy: "estimated", unavailable: "Telemetry SQL API is not configured" };
    },
  };
}

async function rollupRow(database: Database, siteId: string, day: string) {
  return database.prepare(
    "select pageviews, sessions, engaged_sessions, new_visitors, engagement_ms from analytics_rollups where grain = 'day' and dimension_type = 'site' and period_start = ?",
  ).bind(day).first<{ pageviews: number; sessions: number; engaged_sessions: number; new_visitors: number; engagement_ms: number }>();
}

function recordingTelemetry(points: TelemetryPoint[]): TelemetryEngine {
  return {
    kind: "duckdb",
    accuracy: "exact",
    async write(_dataset, written) {
      points.push(...written);
      return written.length;
    },
    async query() {
      return { rows: [], sampled: false, accuracy: "exact" };
    },
    async maintain() {
      return { strategy: "application", deleted: 0 };
    },
    async deleteIndex() {
      return undefined;
    },
    async close() {
      return undefined;
    },
  };
}

function memoryCache(): Cache {
  const values = new Map<string, string>();
  return {
    async get(key) {
      return values.get(key) ?? null;
    },
    async put(key, value) {
      values.set(key, value);
    },
    async delete(key) {
      values.delete(key);
    },
    async getMany(keys: readonly string[]) { return Promise.all(keys.map((key: string) => this.get(key))); },
    async list() {
      return [...values.keys()];
    },
  };
}

function digest(): CryptoService {
  return testDouble<CryptoService>({
    async digest(value) {
      return `hash:${value}`;
    },
  });
}

function failingDigest(): CryptoService {
  return testDouble<CryptoService>({
    async digest() {
      throw new Error("Crypto digest domain is not configured: analytics-identity");
    },
  });
}

async function openDatabase() {
  const directory = await mkdtemp(join(tmpdir(), "sitenera-analytics-"));
  const Sqlite = await loadSqliteConstructor();
  const database = createSqliteDatabase(join(directory, "analytics.sqlite"), Sqlite);
  database.execute(renderSqlSchema([...cmsTables, translationSourceIntentTable, ...configTables, ...analyticsTables, ...chatTables]));
  return {
    database: database as Database,
    async close() {
      database.close();
      await rm(directory, { recursive: true, force: true });
    },
  };
}

function normalizedSql(sql: string) {
  return sql.replace(/"[a-z_]+"\./g, "").replaceAll('"', "");
}
