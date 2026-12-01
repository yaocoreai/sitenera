import { readFile } from "node:fs/promises";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { setTimeout } from "node:timers/promises";
import { parseArgs } from "node:util";

const { values } = parseArgs({ options: {
  site: { type: "string" }, admin: { type: "string" }, "admin-shell": { type: "string" }, session: { type: "string" },
  count: { type: "string" }, concurrency: { type: "string" },
  "timeout-ms": { type: "string", default: "8000" },
  "stage-seconds": { type: "string", default: "600" },
  "drain-seconds": { type: "string", default: "20" },
} });

function localOrigin(value) {
  const url = new URL(value);
  if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || url.origin !== value) {
    throw new Error("The benchmark requires an explicit loopback HTTP origin");
  }
  return url.origin;
}

function integer(value, name, max) {
  const result = Number(value);
  if (!Number.isSafeInteger(result) || result < 1 || result > max) throw new Error("Invalid " + name);
  return result;
}

const site = localOrigin(values.site);
const admin = localOrigin(values.admin);
const adminShell = localOrigin(values["admin-shell"] ?? admin);
const count = integer(values.count, "count", 1_000_000);
const concurrency = integer(values.concurrency, "concurrency", 512);
const timeoutMs = integer(values["timeout-ms"], "timeout-ms", 60_000);
const stageMs = integer(values["stage-seconds"], "stage-seconds", 7200) * 1000;
const drainMs = integer(values["drain-seconds"], "drain-seconds", 600) * 1000;
const cookie = (await readFile(values.session, "utf8")).trim();
if (!cookie) throw new Error("An authenticated benchmark session is required");

const queue = "/_/admin/queue/runtime-read";
const event = "/_/admin/event/runtime-read";
const schedule = "/_/admin/schedule/runtime-read";
const trigger = "/_/admin/schedule/run-trigger";
const scheduledJob = { key: "analytics.sync-search-report", traces: new Set() };
const publicRead = "/_/public/cms-page/get?path=%2F&host=127.0.0.1";
const cases = [
  { key: "theme-home", url: site + "/", html: true, weight: 78 },
  { key: "service-page", url: site + publicRead, weight: 12 },
  { key: "admin-shell", url: adminShell + "/", html: true, weight: 2 },
  { key: "admin-queue", url: site + queue, authenticated: true, pendingMetric: "ready", weight: 2 },
  { key: "admin-event", url: site + event, authenticated: true, pendingMetric: "ready", weight: 2 },
  { key: "admin-schedule", url: site + schedule, authenticated: true, pendingMetric: "overdue", weight: 2 },
  { key: "schedule-inline", url: site + trigger, authenticated: true, scheduleKey: "survey.translation.reconcile", weight: 1 },
  { key: "schedule-enqueue", url: site + trigger, authenticated: true, scheduleKey: "analytics.search-performance", job: scheduledJob, weight: 1 },
];
for (const item of cases) {
  item.durations = new Float64Array(Math.ceil(count / 100) * item.weight);
  item.statuses = Object.create(null);
  item.failures = [];
  item.slow = [];
  item.n = 0;
  item.errors = 0;
}
const pattern = cases.flatMap(item => Array(item.weight).fill(item));
const backgroundCases = cases.filter(item => item.pendingMetric);
const output = (kind, details) => console.log(JSON.stringify({ at: new Date().toISOString(), kind, ...details }));

const isCount = count => Number.isSafeInteger(count) && count >= 0;
const consumerStates = new Set(["idle", "running", "stalled", "disabled"]);
const hasMissingMetrics = state => Object.values(state).some(metric => Boolean(metric.error));
const transportError = error => error instanceof Error
  ? error.name + ":" + (error.cause?.code ?? error.message)
  : String(error);

async function request(item, signal, traceId) {
  const headers = item.authenticated ? { origin: admin, cookie } : {};
  const timeout = AbortSignal.timeout(timeoutMs);
  const init = { headers, redirect: "manual", signal: signal ? AbortSignal.any([signal, timeout]) : timeout };
  if (item.scheduleKey) {
    headers["content-type"] = "application/json";
    headers["x-request-id"] = traceId;
    init.method = "POST";
    item.scheduledAt = Math.max(Date.now(), (item.scheduledAt ?? 0) + 1);
    init.body = JSON.stringify({ scheduleKey: item.scheduleKey, scheduledAt: new Date(item.scheduledAt).toISOString() });
  }
  const response = await fetch(item.url, init);
  const responseRequestId = response.headers.get("x-request-id");
  const requestId = traceId ?? responseRequestId;
  if (item.html) {
    const mediaType = response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
    const error = response.status !== 200 ? "unexpected_http_status"
      : mediaType !== "text/html" ? "unexpected_html_response" : undefined;
    await response.arrayBuffer();
    return { status: response.status, requestId, error };
  }
  const raw = await response.text();
  let reply;
  try { reply = JSON.parse(raw); } catch {}
  let error = reply?.error?.code;
  if (response.status !== 200) error ??= "unexpected_http_status";
  else if (!reply?.data) error ??= "unexpected_response";
  else if (item.scheduleKey) {
    if (reply.data.accepted === false && typeof reply.data.status === "string" && reply.data.status) {
      error ??= "schedule_" + reply.data.status;
    } else if (reply.data.accepted !== true || typeof reply.data.runId !== "string" || !reply.data.runId.trim()) {
      error ??= "invalid_schedule_receipt";
    } else if (responseRequestId !== traceId) {
      error ??= responseRequestId ? "mismatched_schedule_trace" : "missing_schedule_trace";
    }
  }
  else if (item.key === "service-page" && reply.data.kind !== "page") error ??= "missing_page";
  else if (item.pendingMetric && (!isCount(reply.data.running) || !isCount(reply.data[item.pendingMetric]) ||
    !consumerStates.has(reply.data.consumer))) error ??= "invalid_background_metrics";
  return { status: response.status, requestId, error, data: reply?.data };
}

function summarize(item) {
  const sorted = item.durations.subarray(0, item.n).sort();
  const quantile = p => sorted.length ? Math.round(sorted[Math.ceil(sorted.length * p) - 1] * 10) / 10 : null;
  return { requests: item.n, errors: item.errors, statuses: item.statuses,
    p50Ms: quantile(.5), p95Ms: quantile(.95), p99Ms: quantile(.99), examples: item.failures, slowExamples: item.slow };
}

async function snapshot(phase, signal) {
  const entries = await Promise.all(backgroundCases.map(async item => {
    try {
      const { data, error, requestId } = await request(item, signal);
      if (error) return [item.key, { error, requestId }];
      const { clocks, ...summary } = data;
      return [item.key, summary];
    } catch (error) {
      return [item.key, { error: transportError(error) }];
    }
  }));
  const state = Object.fromEntries(entries);
  if (phase !== "during" || !signal?.aborted) output("background", { phase, ...state });
  return state;
}

function pendingBackground(state) {
  const pending = {};
  for (const { key, pendingMetric } of backgroundCases) {
    const metric = state[key];
    if (metric.error) {
      pending[key] = metric;
      continue;
    }
    const detail = {};
    if (metric.consumer === "stalled") detail.consumer = metric.consumer;
    if (metric.running > 0) detail.running = metric.running;
    if (metric[pendingMetric] > 0) detail[pendingMetric] = metric[pendingMetric];
    if (Object.keys(detail).length) pending[key] = detail;
  }
  return pending;
}

async function verifyJobs(createdAfter) {
  const pending = new Set(scheduledJob.traces);
  const matched = new Map();
  const visitedCursors = new Set();
  const byStatus = Object.create(null);
  const examples = [];
  let duplicates = 0;
  let pagesChecked = 0;
  let cursor;
  let error;
  let scanComplete = pending.size === 0;
  const started = performance.now();
  const budget = AbortSignal.timeout(drainMs);
  const createdFrom = new Date(createdAfter).toISOString();
  try {
    while (!scanComplete && !budget.aborted) {
      const url = new URL("/_/admin/queue/job-list", site);
      url.searchParams.set("jobKey", scheduledJob.key);
      url.searchParams.set("limit", "100");
      url.searchParams.set("view", "verification");
      url.searchParams.set("createdFrom", createdFrom);
      if (cursor) url.searchParams.set("cursor", cursor);
      const response = await fetch(url, {
        headers: { origin: admin, cookie },
        redirect: "manual",
        signal: AbortSignal.any([budget, AbortSignal.timeout(timeoutMs)]),
      });
      const reply = await response.json();
      if (response.status !== 200 || reply.error || !Array.isArray(reply.data?.items)) {
        throw new Error("Job list verification returned HTTP " + response.status);
      }
      const { items, nextCursor } = reply.data;
      for (const job of items) {
        if (!scheduledJob.traces.has(job.traceId)) continue;
        if (typeof job.id !== "string" || !job.id || typeof job.status !== "string" || !job.status) {
          throw new Error("Job list returned an invalid job for a scheduled request");
        }
        const firstJob = matched.get(job.traceId);
        if (firstJob === job.id) throw new Error("Job list repeated a previously seen job");
        if (firstJob !== undefined) duplicates += 1;
        else {
          matched.set(job.traceId, job.id);
          pending.delete(job.traceId);
        }
        byStatus[job.status] = (byStatus[job.status] ?? 0) + 1;
        if ((firstJob !== undefined || job.status !== "completed") && examples.length < 8) {
          examples.push({
            jobId: job.id, requestId: job.traceId, status: job.status,
            ...(firstJob === undefined ? {} : { firstJobId: firstJob }),
          });
        }
      }
      pagesChecked += 1;
      if (nextCursor === undefined) {
        scanComplete = true;
        break;
      }
      const oldestAt = Date.parse(items.at(-1)?.createdAt);
      if (typeof nextCursor !== "string" || !nextCursor || !Number.isFinite(oldestAt) || visitedCursors.has(nextCursor)) {
        throw new Error("Job list returned an invalid page or repeated cursor");
      }
      if (oldestAt < createdAfter) {
        scanComplete = true;
        break;
      }
      visitedCursors.add(nextCursor);
      cursor = nextCursor;
    }
  } catch (failure) {
    error = budget.aborted ? "job_verification_time_budget" : transportError(failure);
  }
  if (!scanComplete) error ??= "job_verification_time_budget";
  const expected = scheduledJob.traces.size;
  const complete = !error && duplicates === 0 && (byStatus.completed ?? 0) === expected;
  output("job-verification", {
    complete, expected, missing: pending.size, duplicates, pagesChecked,
    elapsedMs: Math.round(performance.now() - started), byStatus, examples, error,
    missingRequestIds: Array.from(pending).slice(0, 8),
  });
  return complete;
}

for (const item of cases.filter(item => !item.scheduleKey)) {
  const result = await request(item);
  if (result.error) throw new Error("Preflight " + item.key + ": " + JSON.stringify(result));
}
if (hasMissingMetrics(await snapshot("before"))) throw new Error("Background baseline was unavailable");
output("start", { site, admin, adminShell, count, concurrency, timeoutMs, stageMs, mix: Object.fromEntries(cases.map(item => [item.key, item.weight])) });
const started = performance.now();
const eventLoopDelay = monitorEventLoopDelay({ resolution: 20 });
eventLoopDelay.enable();
const eventLoopMetrics = () => ({
  samples: eventLoopDelay.count,
  p99Ms: eventLoopDelay.count ? Math.round(eventLoopDelay.percentile(99) / 100_000) / 10 : null,
  maxMs: eventLoopDelay.count ? Math.round(eventLoopDelay.max / 100_000) / 10 : null,
});
const stageSignal = AbortSignal.timeout(stageMs);
const createdAfter = Date.now() - 1_000;
let next = 0, completed = 0, errors = 0, windowCount = 0, windowErrors = 0, windowSlow = 0;
let stop, stopWindow;
function checkWindow(full) {
  if (stop || !windowCount) return;
  if (full && windowErrors / windowCount >= .02) stop = "error_rate";
  if (!stop && windowSlow / windowCount >= .05) stop = "request_latency";
  if (stop) {
    stopWindow = {
      completed,
      requests: windowCount,
      errors: windowErrors,
      slow: windowSlow,
      atMs: Math.round(performance.now() - started),
    };
  }
}
let nextReport = started + 5000;
const monitoring = new AbortController();
let monitoringFailures = 0;
const monitor = (async () => {
  while (!monitoring.signal.aborted) {
    try { await setTimeout(15_000, undefined, { signal: monitoring.signal }); }
    catch (error) {
      if (monitoring.signal.aborted) return;
      throw error;
    }
    if (!monitoring.signal.aborted) {
      const state = await snapshot("during", monitoring.signal);
      if (!monitoring.signal.aborted && hasMissingMetrics(state)) monitoringFailures += 1;
    }
  }
})();
const agents = Array.from({ length: concurrency }, async () => {
  while (next < count && !stop) {
    if (stageSignal.aborted || performance.now() - started >= stageMs) { stop = "stage_time_budget"; break; }
    const index = next++;
    const item = pattern[(index * 37) % pattern.length];
    const begin = performance.now();
    const traceId = item.scheduleKey ? crypto.randomUUID() : undefined;
    let result;
    try { result = await request(item, stageSignal, traceId); }
    catch (error) {
      if (stageSignal.aborted) stop ??= "stage_time_budget";
      result = { status: "transport", requestId: traceId, error: stageSignal.aborted ? "stage_time_budget" : transportError(error) };
    }
    if (!result.error && item.job?.traces.has(result.requestId)) result.error = "duplicate_job_trace";
    const duration = performance.now() - begin;
    item.durations[item.n++] = duration;
    item.statuses[result.status] = (item.statuses[result.status] ?? 0) + 1;
    completed++;
    windowCount++;
    if (duration > 3000) {
      windowSlow++;
      if (item.slow.length < 8) item.slow.push({
        durationMs: Math.round(duration), atMs: Math.round(performance.now() - started),
        status: result.status, requestId: result.requestId,
      });
    }
    if (result.error) {
      item.errors++;
      errors++;
      windowErrors++;
      if (item.failures.length < 8) item.failures.push({ status: result.status, error: result.error, requestId: result.requestId });
    } else if (item.job) {
      item.job.traces.add(result.requestId);
    }
    if (windowCount >= 250) {
      checkWindow(true);
      windowCount = windowErrors = windowSlow = 0;
    }
    if (performance.now() >= nextReport) {
      nextReport = performance.now() + 5000;
      output("progress", { completed, errors, rps: Math.round(completed * 1000 / (performance.now() - started)),
        rssMiB: Math.round(process.memoryUsage.rss() / 2 ** 20), clientEventLoopDelay: eventLoopMetrics() });
    }
  }
});
await Promise.all(agents);
checkWindow(false);
const elapsed = (performance.now() - started) / 1000;
eventLoopDelay.disable();
monitoring.abort();
await monitor;
output("result", { count, concurrency, completed, errors, stopped: stop ?? null, stopWindow, elapsed,
  rps: completed / elapsed, monitoringFailures, clientEventLoopDelay: eventLoopMetrics(),
  routes: Object.fromEntries(cases.map(item => [item.key, summarize(item)])) });
const drainStarted = performance.now();
const drainSignal = AbortSignal.timeout(drainMs);
let pending = pendingBackground(await snapshot("after", drainSignal));
while (Object.keys(pending).length && !drainSignal.aborted) {
  try { await setTimeout(1000, undefined, { signal: drainSignal }); }
  catch (error) {
    if (drainSignal.aborted) break;
    throw error;
  }
  pending = pendingBackground(await snapshot("draining", drainSignal));
}
const drained = Object.keys(pending).length === 0;
output("drain", { complete: drained, elapsedMs: Math.round(performance.now() - drainStarted), pending });
const jobsCompleted = await verifyJobs(createdAfter);
if (stop || errors || monitoringFailures || !drained || !jobsCompleted) process.exitCode = 1;
