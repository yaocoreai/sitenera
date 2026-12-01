import { translationSourceIntentTable } from "@service/common/translation/source-intent-table.ts";
import "@service/app/background-modules.ts";
import { createServiceAppContext } from "@sitenera/service/scope.ts";
import { openBackgroundRuntime } from "@service/common/queue/open.ts";
import { queueTables } from "@service/common/queue/tables.ts";
import { scheduleTables } from "@service/common/schedule/tables.ts";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createSqliteDatabase, loadSqliteConstructor } from "@platform/database/sqlite.ts";
import type { TelemetryEngine } from "@platform/telemetry/engine.ts";
import { configTables } from "@service/common/config/tables.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import type { Database } from "@platform/capability/contracts.ts";
import { analyticsTables } from "@service/features/analytics/tables.ts";
import { chatTables } from "@service/features/chat/tables.ts";
import { cmsTables } from "@service/features/cms/tables.ts";
import { createCmsSiteService } from "@service/features/cms/site/service.ts";
import { readAnalyticsOverview } from "@service/features/analytics/report.ts";
import { closeAnalyticsPeriods } from "@service/features/analytics/rollup.ts";
import { writeAnalyticsSettings } from "@service/features/analytics/settings.ts";
import { firstRetainedLocalDay, localDay, nextLocalDay, previousLocalDay } from "@service/features/analytics/time.ts";

test("analytics overview reads a closed day when telemetry has no pageviews or sessions", async () => {
  const opened = await openDatabase();
  try {
    const site = await createCmsSiteService(opened.database).create({
      defaultLocale: "en",
      supportedLocales: ["en"],
      defaultCurrency: "usd",
    });
    await writeAnalyticsSettings(opened.database, { siteId: site.id, consent: "exempt", timezone: "UTC" });
    const day = firstRetainedLocalDay(new Date(), "UTC");
    const entryId = "00000000-0000-4000-8000-0000000000ac";
    await insertRollup(opened.database, day, 4, 2, { sessions: 3, engagedSessions: 1, newVisitors: 2 });
    await insertRollup(opened.database, day, 4, 0, { dimension: "entry", key: entryId });
    await insertRollup(opened.database, day, 4, 0, { dimension: "locale", key: "en" });
    await insertRollup(opened.database, day, 4, 0, { dimension: "channel", key: "direct" });
    const report = await readAnalyticsOverview(opened.database, idleTelemetry(), { siteId: site.id, from: day, to: day });
    assert.equal(report.totals.pageviews, 4);
    assert.equal(report.totals.sessions, 3);
    assert.equal(report.totals.users, 2);
    assert.equal(report.totals.newVisitors, 2);
    assert.equal(report.totals.engagedSessions, 1);
    assert.equal(report.series.find((row) => row.day === day)?.pageviews, 4);
    assert.equal(report.cumulative, true);
    assert.equal(report.scope, "telemetry");
    assert.match(report.note ?? "", /pages, languages, and channels only/);
    assert.deepEqual(report.devices, []);
    assert.deepEqual(report.pages, [{ key: entryId, pageviews: 4 }]);
    assert.deepEqual(report.locales, [{ key: "en", pageviews: 4 }]);
    assert.deepEqual(report.channels, [{ key: "direct", pageviews: 4 }]);
  } finally {
    await opened.close();
  }
});

test("analytics close leaves an already closed day in place", async () => {
  const opened = await openDatabase();
  try {
    const site = await createCmsSiteService(opened.database).create({
      defaultLocale: "en",
      supportedLocales: ["en"],
      defaultCurrency: "usd",
    });
    await writeAnalyticsSettings(opened.database, { siteId: site.id, consent: "exempt", timezone: "UTC" });
    const today = localDay(new Date(), "UTC");
    await insertRollup(opened.database, today, 4, 2, { sessions: 3 });
    await closeAnalyticsPeriods(opened.database, idleTelemetry(), new Date());
    const row = await opened.database.prepare(
      "select pageviews, sessions, final, totals_applied from analytics_rollups where grain = 'day' and dimension_type = 'site' and period_start = ?",
    ).bind(today).first<{ pageviews: number; sessions: number; final: number; totals_applied: number }>();
    assert.equal(row?.pageviews, 4);
    assert.equal(row?.sessions, 3);
    assert.equal(row?.final, 1);
    assert.equal(row?.totals_applied, 1);
  } finally {
    await opened.close();
  }
});

test("analytics comparison keeps an imported day beside a later live day", async () => {
  const opened = await openDatabase();
  try {
    const site = await createCmsSiteService(opened.database).create({
      defaultLocale: "en",
      supportedLocales: ["en"],
      defaultCurrency: "usd",
    });
    await writeAnalyticsSettings(opened.database, { siteId: site.id, consent: "exempt", timezone: "UTC" });
    const closedDay = firstRetainedLocalDay(new Date(), "UTC");
    const liveDay = nextLocalDay(closedDay);
    const from = nextLocalDay(liveDay);
    const to = nextLocalDay(from);
    await insertRollup(opened.database, closedDay, 4, 2, { sessions: 2, newVisitors: 1 });
    await insertRollup(opened.database, liveDay, 50, 9, { sessions: 50, newVisitors: 50 });
    const telemetry = dayTelemetry(new Map([
      [closedDay, { pageviews: 0, sessions: 0 }],
      [liveDay, { pageviews: 5, sessions: 1 }],
    ]));
    const direct = await readAnalyticsOverview(opened.database, telemetry, { siteId: site.id, from: closedDay, to: liveDay });
    assert.equal(direct.totals.pageviews, 9);
    assert.equal(direct.totals.sessions, 3);
    assert.equal(direct.totals.newVisitors, 1);
    assert.equal(direct.series.find((row) => row.day === closedDay)?.pageviews, 4);
    assert.equal(direct.series.find((row) => row.day === liveDay)?.pageviews, 5);
    const report = await readAnalyticsOverview(opened.database, telemetry, { siteId: site.id, from, to });
    assert.equal(report.comparison?.from, closedDay);
    assert.equal(report.comparison?.to, liveDay);
    assert.equal(report.comparison?.pageviews, 9);
    assert.equal(report.comparison?.sessions, 3);
    assert.equal(report.comparison?.newVisitors, 1);
    assert.equal(report.comparison?.users, null);
  } finally {
    await opened.close();
  }
});

function dayTelemetry(days: ReadonlyMap<string, { pageviews: number; sessions: number }>): TelemetryEngine {
  return {
    ...idleTelemetry(),
    async query(_dataset, query) {
      if (query.groupBy?.length) return { rows: [], sampled: false, accuracy: "exact" };
      const where = query.where ?? [];
      const start = String(where.find((item) => item.field === "timestamp" && item.op === "gte")?.value ?? "").slice(0, 10);
      const end = String(where.find((item) => item.field === "timestamp" && item.op === "lt")?.value ?? "").slice(0, 10);
      if (query.groupByDay) {
        return { rows: [...days].filter(([day]) => day >= start && day < end).map(([calendarDay, counts]) => ({ calendarDay, ...counts, users: counts.pageviews > 0 ? 1 : 0 })), sampled: false, accuracy: "exact" };
      }
      const totals = { pageviews: 0, sessions: 0, users: 0, newVisitors: 0, engagementMs: 0, engagedSessions: 0 };
      let day = start;
      for (let guard = 0; day && end && day < end && guard < 400; guard += 1) {
        const found = days.get(day);
        if (found) {
          totals.pageviews += found.pageviews;
          totals.sessions += found.sessions;
          totals.users += found.pageviews > 0 ? 1 : 0;
        }
        day = nextLocalDay(day);
      }
      return { rows: [totals], sampled: false, accuracy: "exact" };
    },
  };
}

test("analytics overview keeps telemetry for a day that already has pageviews", async () => {
  const opened = await openDatabase();
  try {
    const site = await createCmsSiteService(opened.database).create({
      defaultLocale: "en",
      supportedLocales: ["en"],
      defaultCurrency: "usd",
    });
    await writeAnalyticsSettings(opened.database, { siteId: site.id, consent: "exempt", timezone: "UTC" });
    const retained = firstRetainedLocalDay(new Date(), "UTC");
    const previous = previousLocalDay(retained);
    const kept = "00000000-0000-4000-8000-0000000000aa";
    await insertRollup(opened.database, previous, 7, 1);
    await insertRollup(opened.database, retained, 50, 1, { sessions: 50 });
    await insertRollup(opened.database, previous, 4, 0, { dimension: "entry", key: kept });
    await insertRollup(opened.database, retained, 9, 0, { dimension: "entry", key: "00000000-0000-4000-8000-0000000000bb" });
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
    assert.equal(report.totals.pageviews, 10);
    assert.deepEqual(report.pages, [{ key: kept, pageviews: 4 }]);
  } finally {
    await opened.close();
  }
});

test("rollup schedules submit once per instant and both jobs close against their execution clock", async t => {
  const { database, close } = await openDatabase();
  t.after(close);
  for (const statement of renderSqlSchema([...queueTables, ...scheduleTables]).split(";")) {
    if (statement.trim()) await database.prepare(statement).run();
  }
  await createCmsSiteService(database).create({
    defaultLocale: "en", supportedLocales: ["en"], defaultCurrency: "usd",
  });
  const messages: unknown[] = [];
  const clocks: number[] = [];
  const app = createServiceAppContext({
    deployment: "workers", mode: "test", database,
    environment: { QUEUE: { async send(body: unknown) { messages.push(body); } } },
  });
  const telemetry: TelemetryEngine = {
    ...idleTelemetry(),
    async maintain(_datasets, now) {
      clocks.push(now.getTime());
      return { strategy: "backend-managed", deleted: 0 };
    },
  };
  const runtime = await openBackgroundRuntime({ ...app, telemetry: async () => telemetry });
  const schedules = ["analytics.rollup", "chat.activity.rollup"];
  const scheduledAt = "2020-01-01T12:15:00.000Z";
  async function submit(at: string) {
    for (const schedule of schedules) {
      const run = await runtime.schedule.trigger({ schedule, scheduledAt: at, triggerSource: "cron", traceId: crypto.randomUUID() });
      assert.equal(run.accepted, true);
    }
  }
  await submit(scheduledAt);
  assert.equal(messages.length, 2);
  assert.deepEqual(clocks, []);
  const started = Date.now();
  for (const message of messages) {
    assert.deepEqual(await runtime.consume(message, { attempt: 1 }), { status: "completed" });
  }
  assert.equal(clocks.length, 2);
  assert.ok(clocks.every(time => started <= time && time <= Date.now()));
  await database.prepare("update schedule_runs set status='consume_failed' where scheduled_at=?").bind(scheduledAt).run();
  await submit(scheduledAt);
  assert.equal(messages.length, 2);
  await submit("2020-01-01T13:15:00.000Z");
  assert.equal(messages.length, 4);
});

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

async function insertRollup(
  database: Database,
  period: string,
  pageviews: number,
  users: number,
  extra: Readonly<{ dimension?: string; key?: string; sessions?: number; engagedSessions?: number; newVisitors?: number }> = {},
) {
  const now = "2020-02-01T00:00:00.000Z";
  await database.prepare(
    `insert into analytics_rollups (
      id, grain, period_start, timezone, dimension_type, dimension_key,
      pageviews, sessions, engaged_sessions, new_visitors, engagement_ms, unique_users,
      users_available, sampled, final, totals_applied, created_at, updated_at
    ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(
    crypto.randomUUID(),
    "day",
    period,
    "UTC",
    extra.dimension ?? "site",
    extra.key ?? "",
    pageviews,
    extra.sessions ?? 0,
    extra.engagedSessions ?? 0,
    extra.newVisitors ?? 0,
    0,
    users,
    1,
    0,
    extra.dimension ? 0 : 1,
    extra.dimension ? 0 : 1,
    now,
    now,
  ).run();
}

async function openDatabase() {
  const directory = await mkdtemp(join(tmpdir(), "sitenera-analytics-closed-"));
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

test("analytics country rows merge DuckDB history with live results only after cutover", async () => {
  const opened = await openDatabase();
  try {
    const site = await createCmsSiteService(opened.database).create({
      defaultLocale: "en", supportedLocales: ["en"], defaultCurrency: "usd",
    });
    await writeAnalyticsSettings(opened.database, { siteId: site.id, consent: "exempt", timezone: "UTC" });
    const day = localDay(new Date(), "UTC");
    const cutover = Date.parse(`${day}T12:00:00Z`);
    const base = idleTelemetry();
    const telemetry: TelemetryEngine = {
      ...base,
      async query(dataset, query) {
        if (query.groupBy?.includes("country")) {
          const boundary = query.where?.find(part => part.field === "timestamp" && part.op === "gte");
          const postCutover = String(boundary?.value).endsWith("12:00:00");
          return { rows: [{ country: "JP", pageviews: postCutover ? 3 : 99 }], sampled: false, accuracy: "exact" };
        }
        return base.query(dataset, query);
      },
    };
    const report = await readAnalyticsOverview(opened.database, telemetry, { siteId: site.id, from: day, to: day }, {
      liveFrom: cutover,
      views: [[cutover - 1000, "JP", 4], [cutover - 2000, "US", 2], [cutover, "US", 99]],
    });
    assert.deepEqual(report.countries, [{ key: "JP", pageviews: 7 }, { key: "US", pageviews: 2 }]);
    assert.equal(report.countriesIncludeArchive, true);
  } finally {
    await opened.close();
  }
});
