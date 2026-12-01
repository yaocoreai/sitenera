import assert from "node:assert/strict";
import test from "node:test";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { mergeComponentAgents } from "../src/common/agent/components.ts";
import { reportAgent, reportSnapshot } from "../src/common/report/agent.ts";
import { formatReportMoney } from "../src/common/report/money.ts";
import { categoryCountDataset, statusCountDataset } from "../src/common/report/category.ts";
import { filteredStatusReport } from "../src/common/report/filtered-status.ts";
import { reportDataset, reportMetrics, reportQueryStatus } from "../src/common/report/model.ts";
import { reportTimeRows } from "../src/common/report/time.ts";
import type { ReportData } from "../src/common/report/types.ts";
import { auditReportData } from "../src/features/cms/seo-audit/report-agent.ts";

const signal = new AbortController().signal;
const traffic: ReportData = {
  id: "traffic", title: "Traffic", status: "ready",
  scope: { siteId: "demo", range: { from: "2026-01-01", to: "2026-01-03", timeZone: "UTC" } },
  metrics: [
    { id: "hits", label: "Hits", unit: { kind: "count" } },
    { id: "sessions", label: "Sessions", unit: { kind: "count" } },
  ],
  summary: { hits: 10, sessions: null },
  datasets: [{
    id: "daily", dimension: { kind: "time", grain: "day", timeZone: "UTC" },
    metricIds: ["hits", "sessions"],
    rows: [
      { key: "2026-01-01", values: { hits: 0, sessions: null, private: 123 } },
      { key: "2026-01-02", values: { hits: 10, sessions: 5 } },
    ],
  }],
};

test("report query status follows the actual cache through initial failure, refresh failure and recovery", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  let fail = true;
  const observer = new QueryObserver(client, {
    queryKey: ["report"],
    queryFn: async () => {
      if (fail) throw new Error("Query failed");
      return traffic;
    },
    enabled: false,
  });
  try {
    assert.equal(reportQueryStatus(observer.getCurrentResult(), false), "loading");
    assert.equal(reportQueryStatus(await observer.refetch(), false), "error");
    fail = false;
    assert.equal(reportQueryStatus(await observer.refetch(), false), "ready");
    fail = true;
    const cached = await observer.refetch();
    assert.deepEqual(cached.data, traffic);
    assert.equal(reportQueryStatus(cached, false), "stale");
    assert.equal(reportQueryStatus(cached, true), "error");
    fail = false;
    assert.equal(reportQueryStatus(await observer.refetch(), false), "ready");
  } finally {
    observer.destroy();
    client.clear();
  }
});

test("one or several metrics use the same report model and validate dataset membership", () => {
  assert.deepEqual(reportMetrics(traffic, ["hits"]).map(({ id }) => id), ["hits"]);
  assert.deepEqual(reportMetrics(traffic, ["hits", "sessions"]).map(({ id }) => id), ["hits", "sessions"]);
  assert.equal(reportDataset(traffic, "daily", ["sessions"]), traffic.datasets[0]);
  assert.throws(() => reportDataset(traffic, "daily", ["unknown"]), /Unknown report metric/);
});

test("status counts preserve additional backend states and distinguish missing data from zero", () => {
  const states = [{ key: "running", label: "Running" }, { key: "completed", label: "Completed" }];
  const loaded = statusCountDataset("runs", "Runs by status", "runs", states, { completed: 5, cancelled: 2 });
  assert.deepEqual(loaded.rows.map(({ key, values }) => [key, values.runs]), [
    ["running", 0], ["completed", 5], ["cancelled", 2],
  ]);
  assert.equal(loaded.unavailable, undefined);
  const missing = statusCountDataset("runs", "Runs by status", "runs", states, undefined);
  assert.equal(missing.rows.length, 0);
  assert.equal(missing.unavailable, "Status counts were not loaded.");
});

test("filtered run counts preserve the current filter for cached data and withhold unavailable counts", async () => {
  const input = {
    id: "schedule-runs", title: "Schedule runs", filters: { scheduleKey: "daily", status: "failed" },
    states: [{ key: "failed", label: "Failed" }, { key: "completed", label: "Completed" }],
    counts: { total: 0, byStatus: {} }, status: "ready" as const, refreshing: false,
  };
  const report = filteredStatusReport(input);
  assert.deepEqual(report.scope, { filters: input.filters });
  assert.deepEqual(report.summary, { records: 0 });
  assert.deepEqual(report.datasets[0]!.rows.map(({ key, values }) => [key, values.records]), [["failed", 0]]);
  const unfiltered = filteredStatusReport({ ...input, filters: { scheduleKey: "daily" } });
  assert.equal(unfiltered.datasets[0]?.rows.length, 2);
  const stale = filteredStatusReport({
    ...input, status: "stale", counts: { total: 2, byStatus: { failed: 2 } },
  });
  assert.deepEqual(stale.scope, { filters: input.filters });
  assert.deepEqual(stale.summary, { records: 2 });
  const revision = crypto.randomUUID();
  const result = await reportAgent(stale, undefined, revision).actions.readDataset!.execute({ datasetId: "records-by-status", revision }, signal);
  assert.equal(result.status, "ok");
  const output = result.output as { status: string; scope: unknown; rows: unknown };
  assert.equal(output.status, "stale");
  assert.deepEqual(output.scope, { filters: input.filters });
  assert.deepEqual(output.rows, [{ key: "failed", label: "Failed", values: { records: 2 } }]);
  const error = filteredStatusReport({ ...input, status: "error" });
  assert.equal(error.status, "error");
  assert.deepEqual(error.summary, { records: null });
  assert.ok(error.datasets[0]?.unavailable);
  const actions = reportAgent(report).actions;
  assert.equal(actions.setDateRange, undefined);
  assert.equal(actions.readDataset?.readOnly, true);
});

test("SEO audit counts distinguish open scans, unavailable rules and review-only findings", async () => {
  const source = {
    id: "seo", title: "SEO", status: "ready" as const, measured: true, complete: false, scoped: true, total: 4,
  };
  const input = { score: 75, progress: 50, scanned: 2, checks: [
    { rule: "Missing title", count: 1 },
    { rule: "Missing description", count: 0 },
    { rule: "Sitemap missing", count: 0, siteOnly: true },
    { rule: "Review description", count: 2, review: true },
  ] };
  const report = auditReportData(source, input);
  assert.deepEqual(report.summary, { healthScore: 0.75, progress: 0.5, scannedPages: 2, plannedPages: 4, issues: 1, reviewFindings: 2 });
  const revision = reportSnapshot(report).revision;
  const rows = await reportAgent(report, undefined, revision).actions.readDataset!.execute({ datasetId: "issues-by-rule", revision }, signal);
  assert.ok("output" in rows);
  assert.deepEqual((rows.output as { rows: { values: unknown }[] }).rows.map(({ values }) => values), [
    { issues: 1 }, { issues: null }, { issues: null },
  ]);
  const complete = auditReportData({ ...source, complete: true }, input);
  assert.equal(complete.datasets[0]?.rows[1]?.values.issues, 0);
  assert.equal(complete.datasets[0]?.rows[2]?.values.issues, null);
  const empty = auditReportData({ ...source, measured: false, total: null }, { ...input, score: null });
  assert.equal(empty.summary.issues, null);
  assert.equal(empty.datasets.length, 0);
});

test("dataset reads are scoped, paginated and preserve zero and missing values", async () => {
  const revision = crypto.randomUUID();
  const { actions } = reportAgent(traffic, undefined, revision);
  assert.equal(actions.readDataset!.readOnly, true);
  assert.deepEqual(await actions.readDataset!.execute({ datasetId: "daily", limit: 1, revision }, signal), {
    status: "ok", output: {
      reportId: "traffic", scope: traffic.scope, status: "ready", refreshing: false, revision, datasetId: "daily", offset: 0, nextOffset: 1,
      datasetTitle: "daily", dimension: traffic.datasets[0]!.dimension, metrics: traffic.metrics,
      rows: [{ key: "2026-01-01", label: "2026-01-01", values: { hits: 0, sessions: null } }],
    },
  });
  const last = await actions.readDataset!.execute({ datasetId: "daily", offset: 1, revision }, signal);
  assert.ok("output" in last);
  assert.equal((last.output as { nextOffset: unknown }).nextOffset, null);
  assert.deepEqual((last.output as { metrics: unknown }).metrics, traffic.metrics);
  assert.equal((await actions.readDataset!.execute({ datasetId: "missing", revision }, signal)).status, "unavailable");
  assert.equal((await actions.readDataset!.execute({ datasetId: "daily", limit: 51, revision }, signal)).status, "invalid_args");
});

test("report reads reject old continuation offsets after an update and distinguish fetch failures from empty data", async () => {
  const first = reportAgent(traffic);
  const inspection = await first.actions.inspect!.execute({}, signal);
  assert.ok("output" in inspection);
  const { revision } = inspection.output as { revision: string };
  const next = { datasetId: "daily", offset: 1, revision };
  const current = reportAgent({
    ...traffic,
    datasets: [{ ...traffic.datasets[0]!, rows: traffic.datasets[0]!.rows.toReversed() }],
  });
  assert.deepEqual(await current.actions.readDataset!.execute(next, signal), {
    status: "unavailable", output: { reason: "report_changed" },
  });
  for (const offset of [0, 1]) {
    assert.deepEqual(await current.actions.readDataset!.execute({ datasetId: "daily", offset }, signal), { status: "invalid_args" });
  }
  for (const status of ["loading", "error"] as const) {
    const pending = reportAgent({ ...traffic, status });
    assert.deepEqual(await pending.actions.readDataset!.execute({ datasetId: "daily", revision }, signal), {
      status: "unavailable", output: { reason: "report_not_ready", status },
    });
  }
  const refreshing = reportAgent({ ...traffic, refreshing: true }, undefined, revision);
  const cached = await refreshing.actions.readDataset!.execute(next, signal);
  assert.ok("output" in cached && cached.output && typeof cached.output === "object");
  assert.equal("refreshing" in cached.output && cached.output.refreshing, true);
});

test("derived report labels, rows and metric definitions invalidate paging even with the same source and dataset IDs", async () => {
  const model = { ...traffic, source: {} };
  const original = reportSnapshot(model);
  const refreshed = { ...model, refreshing: true };
  assert.equal(reportSnapshot(refreshed, original).revision, original.revision);
  assert.equal(reportSnapshot(model, original), original);
  const dataset = model.datasets[0]!;
  for (const revised of [
    { ...model, datasets: [{ ...dataset, rows: [{ ...dataset.rows[0]!, label: "Updated label" }, dataset.rows[1]!] }] },
    { ...model, datasets: [{ ...dataset, rows: dataset.rows.toReversed() }] },
    { ...model, metrics: [{ ...model.metrics[0]!, description: "Updated counting rule" }, model.metrics[1]!] },
    { ...model, summary: { ...model.summary, hits: 12 } },
  ]) {
    const { revision } = reportSnapshot(revised, original);
    assert.notEqual(revision, original.revision);
    const result = await reportAgent(revised, undefined, revision).actions.readDataset!.execute({
      datasetId: "daily", revision: original.revision,
    }, signal);
    assert.deepEqual(result, { status: "unavailable", output: { reason: "report_changed" } });
  }
});

test("report paging preserves long analytics paths across the tool response size limit", async () => {
  const paths = Array.from({ length: 50 }, (_, index) => `/${index}/${"x".repeat(490)}`);
  const revision = crypto.randomUUID();
  const { actions } = reportAgent({
    ...traffic,
    datasets: [{
      id: "pages", dimension: { kind: "category", label: "Page" }, metricIds: ["hits"],
      rows: paths.map((key) => ({ key, label: key, values: { hits: 1 } })),
    }],
  }, undefined, revision);
  const first = await actions.readDataset!.execute({ datasetId: "pages", limit: 50, revision }, signal);
  assert.equal(first.status, "ok");
  assert.ok("output" in first);
  const page = first.output as { nextOffset: number; revision: string; rows: { key: string; label: string }[] };
  assert.ok(page.nextOffset > 0 && page.nextOffset < 50);
  assert.equal(page.nextOffset, page.rows.length);
  assert.ok(JSON.stringify(first).length < 30_100);
  const next = await actions.readDataset!.execute({ datasetId: "pages", offset: page.nextOffset, limit: 50, revision: page.revision }, signal);
  assert.equal(next.status, "ok");
  assert.ok("output" in next);
  const end = next.output as { nextOffset: number | null; rows: typeof page.rows };
  assert.equal(end.nextOffset, null);
  assert.deepEqual([...page.rows, ...end.rows].map(({ key, label }) => [key, label]), paths.map((path) => [path, path]));
});

test("oversized analytics labels preserve counts and an oversized key reports where paging can resume", async () => {
  const revision = crypto.randomUUID();
  const longLabel = "CMS caption ".repeat(3000);
  const { actions } = reportAgent({
    ...traffic,
    datasets: [{
      id: "pages", dimension: { kind: "category", label: "Page" }, metricIds: ["hits"],
      rows: [
        { key: "/first", values: { hits: 1 } },
        { key: "entry-id", label: longLabel, values: { hits: 7 } },
        { key: "/" + "x".repeat(32_000), values: { hits: 3 } },
        { key: "/last", values: { hits: 2 } },
      ],
    }],
  }, undefined, revision);
  const read = (offset: number) => actions.readDataset!.execute({ datasetId: "pages", revision, offset }, signal);
  assert.equal(((await read(0)).output as { nextOffset: number }).nextOffset, 1);
  const shortened = (await read(1)).output as { rows: unknown[]; nextOffset: number };
  assert.deepEqual(shortened.rows, [{ key: "entry-id", label: longLabel.slice(0, 200), labelTruncated: true, values: { hits: 7 } }]);
  assert.equal(shortened.nextOffset, 2);
  assert.deepEqual(await read(2), { status: "unavailable", output: {
    reason: "dataset_row_too_large", datasetId: "pages", revision, offset: 2, nextOffset: 3,
  } });
  const last = (await read(3)).output as { rows: unknown[]; nextOffset: null };
  assert.deepEqual(last.rows, [{ key: "/last", label: "/last", values: { hits: 2 } }]);
  assert.equal(last.nextOffset, null);
});

test("classified counts expose their definitions and keep their original metric", async () => {
  const description = "Current visibility of comments created in this range.";
  const visibility = categoryCountDataset("visibility", "Visibility", "comments", [
    { key: "visible", label: "Visible", count: 4 },
    { key: "hidden", count: 0 },
  ], description);
  const revision = crypto.randomUUID();
  const { actions } = reportAgent({
    id: "comments", title: "Comments", status: "ready",
    metrics: [{ id: "comments", label: "Comments", unit: { kind: "count" } }],
    summary: {},
    datasets: [visibility],
  }, undefined, revision);
  const inspection = await actions.inspect!.execute({}, signal);
  assert.ok("output" in inspection);
  const inspected = inspection.output as { datasets: { description: string; metricIds: string[] }[] };
  assert.equal(inspected.datasets[0]?.description, description);
  assert.deepEqual(inspected.datasets[0]?.metricIds, ["comments"]);
  const data = await actions.readDataset!.execute({ datasetId: "visibility", revision }, signal);
  assert.ok("output" in data);
  assert.equal((data.output as { description: string }).description, description);
  assert.deepEqual((data.output as { rows: unknown[] }).rows, [
    { key: "visible", label: "Visible", values: { comments: 4 } },
    { key: "hidden", label: "hidden", values: { comments: 0 } },
  ]);
});

test("two reports expose independent actions and only a date-controlled report can navigate", async () => {
  const changes: unknown[] = [];
  const dateControl = {
    maxDays: 3,
    change: (range: unknown) => changes.push(range),
    query: () => "?from=2026-01-02&to=2026-01-04",
  };
  const inventory = { ...traffic, id: "inventory", scope: { siteId: "demo" }, datasets: [] };
  const merged = mergeComponentAgents(undefined, [
    { id: "one", kind: "report", signal, read: () => reportAgent(traffic, dateControl) },
    { id: "two", kind: "report", signal, read: () => reportAgent(inventory) },
  ], undefined)!;
  assert.deepEqual(Object.keys(merged.actions), ["report.one.inspect", "report.one.readDataset", "report.one.setDateRange", "report.two.inspect"]);
  const inspect = await merged.actions["report.one.inspect"]!.execute({}, signal);
  assert.equal((inspect.output as { dateRangeMaxDays?: number }).dateRangeMaxDays, 3);
  const setRange = merged.actions["report.one.setDateRange"]!;
  assert.deepEqual(await setRange.execute({ from: "2026-01-05", to: "2026-01-04" }, signal), {
    status: "unavailable", output: { reason: "invalid_date_range" },
  });
  assert.deepEqual(await setRange.execute({ from: "2026-01-01", to: "2026-01-04" }, signal), {
    status: "unavailable", output: { reason: "date_range_too_long", days: 4, maxDays: 3 },
  });
  assert.equal((await setRange.execute({ from: "2026-02-30", to: "2026-03-01" }, signal)).status, "invalid_args");
  const current = traffic.scope!.range!;
  assert.deepEqual(await setRange.execute({ from: current.from, to: current.to }, signal), {
    status: "ok", outcome: "unchanged", output: { requestedFrom: current.from, requestedTo: current.to, change: "unchanged" },
  });
  assert.deepEqual(changes, []);
  const changed = await setRange.execute({ from: "2026-01-02", to: "2026-01-04" }, signal);
  assert.deepEqual(changed, {
    status: "ok", outcome: "requested", followQuery: "?from=2026-01-02&to=2026-01-04",
    output: { requestedFrom: "2026-01-02", requestedTo: "2026-01-04", change: "requested" },
  });
  assert.deepEqual(changes, [{ from: "2026-01-02", to: "2026-01-04" }]);
});

test("report inspection pages metadata and checks the revision before continuing", async () => {
  const metrics = Array.from({ length: 90 }, (_, index) => ({ id: `metric-${index}`, unit: "count" as const, label: "M".repeat(130) }));
  const summary = Object.fromEntries(metrics.map(({ id }, i) => [id, i]));
  const { actions } = reportAgent({ ...traffic, metrics, summary, comparisons: [{ id: "prior", label: "Prior", values: summary }] });
  const inspect = (args = {}) => actions.inspect!.execute(args, signal);
  const first = await inspect();
  assert.equal(first.status, "ok");
  type Page = { revision: string; metrics: { id: string }[]; summary: Record<string, number>; nextMetricOffset?: number; comparisons: { values: Record<string, number> }[] };
  let page = first.output as Page;
  assert.ok(page.nextMetricOffset);
  assert.deepEqual(Object.keys(page.summary), page.metrics.map(({ id }) => id));
  assert.deepEqual(page.comparisons[0]?.values, page.summary);
  const stale = await inspect({ revision: crypto.randomUUID(), metricOffset: page.nextMetricOffset });
  assert.deepEqual(stale, { status: "unavailable", output: { reason: "report_changed" } });
  const seen = page.metrics.map(({ id }) => id);
  while (page.nextMetricOffset !== undefined) {
    const next = await inspect({ revision: page.revision, metricOffset: page.nextMetricOffset });
    assert.equal(next.status, "ok");
    assert.ok(JSON.stringify(next).length < 26_000);
    page = next.output as Page;
    seen.push(...page.metrics.map(({ id }) => id));
  }
  assert.deepEqual(seen, metrics.map(({ id }) => id));
});

test("payment values use the original currency and retain minor units exactly", () => {
  assert.equal(formatReportMoney(1234, "JPY", "en-US"), "¥1,234");
  assert.equal(formatReportMoney(12345, "USD", "en-US"), "$123.45");
  assert.equal(formatReportMoney(-1, "USD", "en-US"), "-$0.01");
  assert.equal(formatReportMoney(9_007_199_254_740_991, "USD", "en-US"), "$90,071,992,547,409.91");
});

test("time trends use chronological spacing and leave gaps without inventing a measurement", () => {
  const first = { key: "2026-01-01", values: { hits: 0 } };
  const last = { key: "2026-01-03", values: { hits: 18 } };
  const rows = reportTimeRows([last, first], "day");
  assert.deepEqual(rows, [
    { time: Date.parse("2026-01-01"), row: first },
    { time: Date.parse("2026-01-02") },
    { time: Date.parse("2026-01-03"), row: last },
  ]);
});
