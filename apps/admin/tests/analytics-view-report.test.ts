import assert from "node:assert/strict";
import test from "node:test";
import type { AnalyticsOverview } from "../src/api/modules/analytics.ts";
import { reportAgent, reportSnapshot } from "../src/common/report/agent.ts";
import type { ReportData } from "../src/common/report/types.ts";
import { analyticsViewReport } from "../src/features/analytics/lib/view-report.ts";
import { reportQueryStatus } from "../src/common/report/model.ts";
import { trafficReport } from "../src/features/analytics/lib/report.ts";
import { splitAnalyticsNote } from "../src/features/analytics/lib/note.ts";

const base: ReportData = {
  id: "site-traffic", title: "Traffic", status: "ready",
  metrics: [
    { id: "pageviews", label: "Pageviews", unit: { kind: "count" } },
    { id: "users", label: "Users", unit: { kind: "count" } },
  ],
  summary: { pageviews: 400, users: 20 },
  datasets: [{ id: "daily-traffic", dimension: { kind: "time", grain: "day", timeZone: "UTC" }, metricIds: ["pageviews"], rows: [] }],
};
const wire = {
  scope: "rollup",
  cumulative: true,
  pages: [{ key: "home", pageviews: 18 }],
  clicks: [{ key: "add", pageviews: 15 }],
  searches: [{ key: "example", pageviews: 4 }],
  searchMisses: [],
  searchClicks: [],
  vitals: [{ key: "cls", pageviews: 2, metric: 300 }, { key: "load", pageviews: 0, metric: 0 }],
  retention: { available: true, frequency: [{ key: "2", pageviews: 2 }], gaps: [{ key: "2-7", pageviews: 5 }], streaks: [], cohorts: [{ day: "2026-01-01", users: 10, day1: 2, day7: 0, day30: null }] },
} satisfies Partial<AnalyticsOverview>;
const source = wire as AnalyticsOverview;
const signal = new AbortController().signal;

test("future daily placeholders use the report receipt date in the reporting time zone", async () => {
  const scope = { siteId: "demo", from: "2026-11-30", to: "2026-12-02", timeZone: "Asia/Shanghai" };
  const receivedAt = Date.parse("2026-11-30T17:00:00Z");
  const data = {
    ...source, from: scope.from, to: scope.to,
    totals: { pageviews: 0, sessions: 0, users: null, engagedSessions: 0, newVisitors: 0, engagementMs: 0 },
    series: [
      { day: "2026-11-30", pageviews: 0, sessions: 0, users: 0 },
      { day: "2026-12-01", pageviews: 0, sessions: 0, users: 0 },
      { day: "2026-12-02", pageviews: 0, sessions: 0, users: null },
    ],
  };
  const report = trafficReport(scope, data, "stale", false, receivedAt);
  assert.equal(report.scope?.range?.to, scope.to);
  assert.equal(report.scope?.receivedOn, "2026-12-01");
  assert.ok(report.notes?.some((note) => note.includes("Empty future buckets")));
  const revision = crypto.randomUUID();
  const { actions } = reportAgent(report, undefined, revision);
  const result = await actions.readDataset!.execute({ datasetId: "daily-traffic", revision }, signal);
  const output = result.output as { scope: { receivedOn: string }; rows: { key: string; values: unknown }[] };
  assert.equal(output.scope.receivedOn, "2026-12-01");
  assert.deepEqual(output.rows.map(({ key, values }) => ({ key, values })), [
    { key: "2026-11-30", values: { pageviews: 0, sessions: 0, users: 0 } },
    { key: "2026-12-01", values: { pageviews: 0, sessions: 0, users: 0 } },
    { key: "2026-12-02", values: { pageviews: null, sessions: null, users: null } },
  ]);
  const refreshed = trafficReport(scope, data, "ready", false, receivedAt + 24 * 60 * 60_000);
  assert.equal(refreshed.datasets[0]?.rows[2]?.values.pageviews, 0);
});

test("daily traffic leaves empty sampled days unavailable", () => {
  const scope = { siteId: "demo", from: "2026-11-26", to: "2026-11-27", timeZone: "UTC" };
  const data: AnalyticsOverview = {
    ...source, ...scope, scope: "telemetry", cumulative: false, sampled: true, trafficSampled: true,
    series: [
      { day: "2026-11-26", pageviews: 0, sessions: 0, users: 0 },
      { day: "2026-11-27", pageviews: 2, sessions: 1, users: 1 },
    ],
  };
  const daily = trafficReport(scope, data, "ready", false).datasets[0];
  assert.deepEqual(daily?.rows.map(({ values }) => values), [
    { pageviews: null, sessions: null, users: null },
    { pageviews: 2, sessions: 1, users: 1 },
  ]);
  assert.match(daily?.description ?? "", /no rows in the sample/);
});

test("trend tools mark missing hourly telemetry and flag potentially filled zeros in time series", async () => {
  const scope = { siteId: "demo", from: "2026-01-01", to: "2026-01-02", timeZone: "UTC" };
  const counts = { pageviews: 0, sessions: 0 };
  const data: AnalyticsOverview = {
    ...source, ...scope, scope: "telemetry", cumulative: false, sampled: false, usersAvailable: false,
    note: "Telemetry query failed",
    totals: { ...counts, users: null, engagedSessions: 0, newVisitors: 0, engagementMs: 0 },
    series: [scope.from, scope.to].map((day) => ({ day, ...counts, users: null })),
    hours: [], weekday: counts, weekend: counts,
    weeks: [{ key: "2025-12-29", ...counts }], months: [{ key: "2026-01", ...counts }],
  };
  const revision = crypto.randomUUID();
  const trends = (overview: AnalyticsOverview) => {
    const traffic = trafficReport(scope, overview, "ready", false);
    return reportAgent(analyticsViewReport(traffic, "trends", overview), undefined, revision).actions;
  };
  const { readDataset } = trends(data);
  assert.deepEqual(await readDataset!.execute({ datasetId: "hours", revision }, signal), {
    status: "unavailable", output: { reason: "Hourly telemetry could not be read." },
  });
  for (const datasetId of ["daily-traffic", "weekdays", "weeks", "months"]) {
    const result = await readDataset!.execute({ datasetId, revision, limit: 1 }, signal);
    assert.equal(result.status, "ok");
    const page = result.output as { description: string; rows: { values: { pageviews: number } }[] };
    assert.match(page.description, /without identifying the affected query.*fallback values/);
    assert.equal(page.rows[0]?.values.pageviews, 0);
  }
  const unavailable = trafficReport(scope, { ...data, trafficAvailable: false, dailyTrafficAvailable: false }, "ready", false);
  assert.equal(unavailable.summary.pageviews, null);
  assert.deepEqual(unavailable.datasets[0]?.rows[0]?.values, { pageviews: null, sessions: null, users: null });
  const second = await readDataset!.execute({ datasetId: "daily-traffic", revision, offset: 1 }, signal);
  assert.match((second.output as { description: string }).description, /Treat them as unverified/);
  assert.equal(trafficReport(scope, data, "ready", false).datasets.find(({ id }) => id === "channels")?.breakdown?.coverage, "listed");

  const buckets = Array.from({ length: 24 }, (_, hour) => ({ key: String(hour), pageviews: 0 }));
  const healthy = trends({ ...data, note: undefined, usersAvailable: true, hours: buckets });
  const hours = await healthy.readDataset!.execute({ datasetId: "hours", revision, limit: 1 }, signal);
  assert.equal(hours.status, "ok");
  assert.deepEqual((hours.output as { rows: unknown }).rows, [{ key: "0", label: "0", values: { pageviews: 0 } }]);
  const daily = await healthy.readDataset!.execute({ datasetId: "daily-traffic", revision }, signal);
  assert.equal((daily.output as { description?: string }).description, undefined);
});

test("comparison inspection preserves unavailable periods and separates zero baselines from missing metrics", async () => {
  const scope = { siteId: "demo", from: "2026-01-03", to: "2026-01-04", timeZone: "Asia/Shanghai" };
  const data = {
    ...source,
    from: scope.from, to: scope.to,
    totals: { pageviews: 12, sessions: 4, users: 3, engagedSessions: 2, newVisitors: 1, engagementMs: 3000 },
    comparison: { from: "2026-01-01", to: "2026-01-02", pageviews: 12, sessions: 0, users: null, newVisitors: 2 },
    yearAgo: null,
  };
  const baseReport = trafficReport(scope, data, "ready", false);
  const { actions } = reportAgent(analyticsViewReport(baseReport, "overview", data));
  const { output } = await actions.inspect!.execute({}, signal);
  const result = output as { summary: unknown; comparisons: unknown[] };
  assert.match(JSON.stringify(result.summary), /"pageviews":12/);
  assert.deepEqual(result.comparisons, [
    {
      id: "previous-period", label: "Previous period",
      range: { from: "2026-01-01", to: "2026-01-02", timeZone: scope.timeZone },
      values: { pageviews: 12, sessions: 0, users: null, newVisitors: 2 },
    },
    {
      id: "year-earlier", label: "Year earlier",
      unavailable: "The comparison period could not be read.", range: null, values: null,
    },
  ]);
  assert.deepEqual(trafficReport(scope, undefined, "loading", false).comparisons, []);
  assert.equal(analyticsViewReport(baseReport, "pages", data).comparisons, undefined);
});

test("traffic breakdowns keep partial device counts separate from the full pageview total", async () => {
  const scope = { siteId: "demo", from: "2026-01-01", to: "2026-01-02", timeZone: "UTC" };
  const data = {
    ...source, from: scope.from, to: scope.to, sampled: false, scope: "telemetry" as const, cumulative: true,
    totals: { pageviews: 100, sessions: 30, users: null, engagedSessions: 12, newVisitors: 4, engagementMs: 6000 },
    channels: [{ key: "direct", pageviews: 100 }],
    devices: [{ key: "desktop", pageviews: 30 }, { key: "mobile", pageviews: 10 }],
  };
  const report = trafficReport(scope, data, "ready", false);
  const deviceBreakdown = { metricId: "pageviews", coverage: "listed", denominator: 40 };
  assert.equal(report.summary.pageviews, 100);
  assert.deepEqual(report.datasets.find(({ id }) => id === "devices")?.breakdown, deviceBreakdown);
  assert.equal(report.datasets.find(({ id }) => id === "devices")?.rowLimit, 20);
  assert.match(report.datasets.find(({ id }) => id === "devices")?.description ?? "", /live telemetry only/);
  assert.deepEqual(report.datasets.find(({ id }) => id === "channels")?.breakdown,
    { metricId: "pageviews", coverage: "all", denominator: 100 });
  assert.equal(report.datasets.find(({ id }) => id === "channels")?.description, undefined);
  assert.equal(report.datasets.find(({ id }) => id === "channels")?.rowLimit, undefined);
  const revision = crypto.randomUUID();
  const page = await reportAgent(report, undefined, revision).actions.readDataset!.execute({ datasetId: "devices", limit: 1, revision }, signal);
  assert.equal(page.status, "ok");
  assert.deepEqual((page.output as { breakdown: unknown }).breakdown, deviceBreakdown);
  const full = trafficReport(scope, { ...data, cumulative: false, usersAvailable: true, devices: [{ key: "desktop", pageviews: 100 }] }, "ready", false);
  assert.equal(full.datasets.find(({ id }) => id === "devices")?.breakdown?.coverage, "all");
  assert.equal(full.datasets.find(({ id }) => id === "channels")?.rowLimit, 20);
  assert.ok(!full.notes?.some((note) => note.includes("Traffic totals are unavailable")));
  assert.ok(trafficReport(scope, { ...data, cumulative: false, usersAvailable: false }, "ready", false)
    .notes?.some((note) => note.includes("Traffic totals are unavailable")));
  assert.ok(!trafficReport(scope, { ...data, scope: "rollup", usersAvailable: false }, "ready", false)
    .notes?.some((note) => note.includes("Traffic totals are unavailable")));
});

test("a report dataset row limit applies across tool pages without implying that rows were omitted", async () => {
  const pages = Array.from({ length: 10 }, (_, index) => ({ key: String(index), pageviews: 10 - index }));
  const data = { ...source, pages };
  const overview = analyticsViewReport(base, "overview", data);
  const revision = crypto.randomUUID();
  const { actions } = reportAgent(overview, undefined, revision);
  const inspected = await actions.inspect!.execute({}, signal);
  const datasets = (inspected.output as { datasets: { id: string; rowLimit?: number; rowCount: number }[] }).datasets;
  assert.equal(datasets.find(({ id }) => id === "daily-traffic")?.rowLimit, undefined);
  assert.equal(datasets.find(({ id }) => id === "top-pages")?.rowLimit, 8);
  assert.equal(datasets.find(({ id }) => id === "top-pages")?.rowCount, 8);
  const input = { datasetId: "top-pages", revision, limit: 5 };
  const first = (await actions.readDataset!.execute(input, signal)).output as { rowLimit: number; nextOffset: number };
  const last = (await actions.readDataset!.execute({ ...input, offset: first.nextOffset }, signal)).output as typeof first;
  assert.equal(first.nextOffset, 5);
  assert.equal(last.nextOffset, null);
  assert.equal(first.rowLimit, 8);
  assert.equal(last.rowLimit, 8);
  const ranked = analyticsViewReport(base, "pages", { ...data, scope: "telemetry", cumulative: false });
  assert.equal(ranked.datasets.find(({ id }) => id === "pages")?.rowLimit, 120);
  assert.equal(analyticsViewReport(base, "pages", data).datasets.find(({ id }) => id === "pages")?.rowLimit, undefined);
});

test("campaign datasets distinguish unavailable history, partial live coverage, and a real empty result", async () => {
  const revision = crypto.randomUUID();
  const input = { datasetId: "campaigns", revision };
  const acquisitionBase: ReportData = { ...base, datasets: [
    { id: "channels", dimension: { kind: "category", label: "Channels" }, metricIds: ["pageviews"], rows: [] },
  ] };
  const readCampaigns = (data: AnalyticsOverview) =>
    reportAgent(analyticsViewReport(acquisitionBase, "acquisition", data), undefined, revision).actions.readDataset!.execute(input, signal);

  for (const scope of ["rollup", "mixed"] as const) {
    assert.deepEqual(await readCampaigns({ ...source, scope, campaigns: [] }), {
      status: "unavailable", output: { reason: "Detail is available within the 90-day detail window." },
    });
  }
  assert.deepEqual(await readCampaigns({ ...source, scope: "telemetry", campaigns: [] }), {
    status: "unavailable", output: { reason: "Detail is not stored in daily totals." },
  });

  const partial = await readCampaigns({ ...source, scope: "telemetry", campaigns: [{ key: "newsletter", pageviews: 6 }] });
  assert.equal(partial.status, "ok");
  const partialOutput = partial.output as { description: string; rows: unknown };
  assert.match(partialOutput.description, /live telemetry only/);
  assert.deepEqual(partialOutput.rows, [{ key: "newsletter", label: "newsletter", values: { pageviews: 6 } }]);

  const empty = await readCampaigns({ ...source, scope: "telemetry", cumulative: false, campaigns: [] });
  assert.equal(empty.status, "ok");
  assert.deepEqual((empty.output as { rows: unknown }).rows, []);
});

test("a failed traffic refresh exposes readable cached data with a distinct status and revision", async () => {
  const data = {
    ...source, from: "2026-01-01", to: "2026-01-02",
    totals: { pageviews: 18, sessions: 12, users: 8, engagedSessions: 4, newVisitors: 2, engagementMs: 6000 },
    series: [{ day: "2026-01-01", pageviews: 18, sessions: 12, users: 8 }],
  };
  const query = { data, isError: true, isRefetchError: true };
  const scope = { siteId: "demo", from: data.from, to: data.to, timeZone: "UTC" };
  const ready = reportSnapshot(trafficReport(scope, data, "ready", false));
  const failed = trafficReport(scope, data, reportQueryStatus(query, false), false);
  assert.equal(failed.status, "stale");
  assert.equal(reportQueryStatus({ ...query, data: undefined }, false), "error");
  assert.equal(reportQueryStatus(query, true), "error");
  const stale = reportSnapshot(failed, ready);
  assert.notEqual(stale.revision, ready.revision);
  const { actions } = reportAgent(failed, undefined, stale.revision);
  const inspection = await actions.inspect!.execute({}, signal);
  assert.match(JSON.stringify(inspection.output), /last successful query/);
  const rows = await actions.readDataset!.execute({ datasetId: "daily-traffic", revision: stale.revision }, signal);
  assert.equal(rows.status, "ok");
  assert.match(JSON.stringify(rows.output), /"status":"stale".*"pageviews":18/);
  assert.deepEqual(await actions.readDataset!.execute({ datasetId: "daily-traffic", revision: ready.revision }, signal), {
    status: "unavailable", output: { reason: "report_changed" },
  });
});

test("the analytics report exposes the active view's datasets and their real metric names", async () => {
  const overview = analyticsViewReport(base, "overview", source);
  assert.deepEqual(overview.datasets.map(({ id }) => id), ["daily-traffic", "top-pages"]);
  const search = analyticsViewReport(base, "search", source);
  assert.equal(search.scope?.filters?.view, "search");
  assert.equal(search.id, "analytics-search");
  assert.deepEqual(search.datasets.map(({ id }) => id), ["search-terms", "empty-searches", "result-clicks"]);
  assert.deepEqual(search.summary, {});
  const revision = crypto.randomUUID();
  const { actions } = reportAgent(search, undefined, revision);
  const result = await actions.readDataset!.execute({ datasetId: "search-terms", revision }, signal);
  assert.ok("output" in result);
  assert.deepEqual((result.output as { rows: unknown }).rows, [{ key: "example", label: "example", values: { searches: 4 } }]);
  const missing = await actions.readDataset!.execute({ datasetId: "empty-searches", revision }, signal);
  assert.deepEqual(missing, { status: "unavailable", output: { reason: "Detail is available within the 90-day detail window." } });
  const empty = analyticsViewReport(base, "search", { ...source, cumulative: false });
  assert.equal(empty.datasets[1]?.unavailable, undefined);
});

test("retention separates visit gap counts from visitors and experience keeps separate units", async () => {
  const retention = analyticsViewReport(base, "retention", source);
  assert.deepEqual(retention.datasets.find(({ id }) => id === "cohorts")?.rows[0]?.values, {
    users: 10, day1: 0.2, day7: 0, day30: null,
  });
  assert.deepEqual(retention.datasets.find(({ id }) => id === "active-days")?.rows[0]?.values, { users: 2 });
  assert.ok(retention.metrics.some(({ id }) => id === "visitGaps"));
  const revision = crypto.randomUUID();
  const gaps = await reportAgent(retention, undefined, revision).actions.readDataset!.execute({ datasetId: "visit-gaps", revision }, signal);
  assert.deepEqual((gaps.output as { rows: unknown[] }).rows, [{ key: "2-7", label: "2-7", values: { visitGaps: 5 } }]);
  const reason = "Retention is calculated for ranges up to 31 days.";
  const unavailable = analyticsViewReport(base, "retention", {
    ...source, retention: { available: false, cohorts: [], frequency: [], gaps: [], streaks: [], note: reason },
  });
  assert.ok(unavailable.datasets.every((dataset) => dataset.unavailable === reason));
  assert.deepEqual(await reportAgent(unavailable, undefined, revision).actions.readDataset!.execute({ datasetId: "visit-gaps", revision }, signal),
    { status: "unavailable", output: { reason } });
  const experience = analyticsViewReport(base, "experience", source);
  assert.deepEqual(experience.datasets[0]?.rows[0]?.values, { samples: 0, averageMs: null });
  assert.deepEqual(experience.datasets[1]?.rows[0]?.values, { samples: 2, averageThousandths: 150 });
});

const mixed = "The range crosses the 90-day telemetry window. Unique users are unavailable. Pages, languages, and channels combine daily totals with the live window. Screen width, time on each page, behavior, search, retention, and hourly counts are omitted.";
const closed = "Days with no live page views use saved daily totals. Those days have pages, languages, and channels only.";

test("a mixed analytics note splits into separate sentences", () => {
  assert.deepEqual(splitAnalyticsNote(`${mixed} ${closed}`), [mixed, closed]);
});
