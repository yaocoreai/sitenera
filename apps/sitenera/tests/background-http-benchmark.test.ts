import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const script = fileURLToPath(new URL("../scripts/benchmarks/background-http.mjs", import.meta.url));

type Scenario = "healthy" | "json-shell" | "overdue" | "missing-baseline" | "slow-drain" | "slow-load"
  | "mixed" | "bad-receipt" | "duplicate-job" | "slow-job-page" | "slow-trigger" | "slow-window";

async function benchmark(scenario: Scenario) {
  let homeReads = 0;
  let scheduleReads = 0;
  const enqueueTraces: string[] = [];
  const mixed = ["mixed", "bad-receipt", "duplicate-job", "slow-job-page", "slow-trigger"].includes(scenario);
  const dir = await mkdtemp(join(tmpdir(), "sitenera-benchmark-"));
  const server = createServer(async (request, response) => {
    const url = new URL(request.url!, "http://127.0.0.1");
    const { pathname: path } = url;
    if (path === "/") {
      homeReads += 1;
      if (scenario === "json-shell") return json(response, { kind: "page" });
      if (scenario === "slow-load" && homeReads >= 3) return;
      if (scenario === "slow-window" && homeReads >= 3) {
        await new Promise(resolve => setTimeout(resolve, 3100));
      }
      response.writeHead(200, { "content-type": "text/html" }).end("<main>Example</main>");
      return;
    }
    if (path.startsWith("/_/public/")) return json(response, { kind: "page" });
    if (path.endsWith("/run-trigger")) {
      let body = "";
      for await (const chunk of request) body += chunk;
      const enqueue = JSON.parse(body).scheduleKey === "analytics.search-performance";
      const trace = String(request.headers["x-request-id"] ?? "fixture-trace");
      if (enqueue) enqueueTraces.push(trace);
      if (enqueue && scenario === "slow-trigger") return;
      response.setHeader("x-request-id", trace);
      if (!enqueue && scenario === "bad-receipt") return json(response, { accepted: "false" });
      return json(response, { accepted: true, runId: enqueue ? "enqueue-run" : "inline-run", status: null });
    }
    if (path.endsWith("/job-list")) {
      if (url.searchParams.get("view") !== "verification" ||
          !Number.isFinite(Date.parse(url.searchParams.get("createdFrom") ?? ""))) {
        response.writeHead(400).end();
        return;
      }
      const cursor = url.searchParams.get("cursor");
      if (cursor && scenario === "slow-job-page") return;
      const again = scenario === "duplicate-job" || scenario === "slow-job-page";
      return json(response, {
        items: [{
          id: cursor ? "duplicate-job" : "expected-job",
          traceId: enqueueTraces[0],
          status: cursor ? "dead_letter" : "completed",
          createdAt: new Date().toISOString(),
        }],
        ...(!cursor && again ? { nextCursor: "next-page" } : {}),
      });
    }
    if (path.includes("/schedule/")) {
      scheduleReads += 1;
      if (scenario === "missing-baseline" && scheduleReads === 2) {
        response.writeHead(503).end();
        return;
      }
      if (scenario === "slow-drain" && scheduleReads >= 3) return;
      json(response, { running: 0, overdue: scenario === "overdue" ? 2 : 0, consumer: "running" });
      return;
    }
    json(response, { running: 0, ready: 0, consumer: "idle" });
  });
  try {
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const origin = `http://127.0.0.1:${address.port}`;
    const session = join(dir, "session");
    await writeFile(session, "local-fixture=session");
    const args = [script, "--site", origin, "--admin", origin, "--session", session,
      "--count", mixed ? "100" : "1", "--concurrency", mixed ? "8" : "1",
      "--drain-seconds", "1", "--timeout-ms", "5000",
      "--stage-seconds", scenario === "slow-window" ? "5" : scenario === "slow-trigger" ? "1" : mixed ? "4" : "1"];
    const result = await run(process.execPath, args, { timeout: 8_000 }).then(
      value => ({ ...value, code: 0 }),
      error => {
        if (typeof error.code !== "number") throw error;
        return error as { stdout: string; stderr: string; code: number };
      },
    );
    const records = result.stdout.trim().split("\n").filter(Boolean).map(line => JSON.parse(line));
    return { ...result, records, enqueueTraces };
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(dir, { recursive: true, force: true });
  }
}

function json(response: ServerResponse, data: object) {
  response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ data }));
}

it("passes a valid workload and drained background", async () => {
  const result = await benchmark("healthy");
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.records.find(record => record.kind === "drain")?.complete, true);
});

it("rejects JSON returned by an HTML route in preflight", async () => {
  const result = await benchmark("json-shell");
  assert.equal(result.code, 1);
  assert.match(result.stderr, /Preflight theme-home.*unexpected_html_response/);
  assert.equal(result.records.some(record => record.kind === "start"), false);
});

it("fails when schedules are still overdue", async () => {
  const result = await benchmark("overdue");
  assert.equal(result.code, 1);
  const drain = result.records.find(record => record.kind === "drain");
  assert.equal(drain?.complete, false);
  assert.deepEqual(drain?.pending["admin-schedule"], { overdue: 2 });
});

it("stops before generating load when the baseline snapshot is unavailable", async () => {
  const result = await benchmark("missing-baseline");
  assert.equal(result.code, 1);
  assert.equal(result.records.some(record => record.kind === "start"), false);
  const snapshot = result.records.find(record => record.phase === "before");
  assert.equal(snapshot?.["admin-schedule"].error, "unexpected_http_status");
});

it("bounds a drain snapshot by the drain budget and reports the missing metric", async () => {
  const result = await benchmark("slow-drain");
  assert.equal(result.code, 1);
  const drain = result.records.find(record => record.kind === "drain");
  assert.equal(drain?.complete, false);
  assert.ok(drain?.elapsedMs < 3000, JSON.stringify(drain));
  assert.ok(drain?.pending["admin-schedule"].error);
});

it("cancels in-flight load requests when the stage budget expires", async () => {
  const result = await benchmark("slow-load");
  assert.equal(result.code, 1);
  const stage = result.records.find(record => record.kind === "result");
  assert.equal(stage?.stopped, "stage_time_budget");
  assert.ok(stage?.elapsed < 3, JSON.stringify(stage));
});

it("records client event-loop delay and the window that triggered the slow-request limit", async () => {
  const result = await benchmark("slow-window");
  assert.equal(result.code, 1);
  const stage = result.records.find(record => record.kind === "result");
  assert.equal(stage?.stopped, "request_latency");
  assert.deepEqual(stage?.stopWindow, { completed: 1, requests: 1, errors: 0, slow: 1, atMs: stage?.stopWindow.atMs });
  assert.ok(stage?.stopWindow.atMs >= 3000);
  assert.ok(stage?.clientEventLoopDelay.samples > 0);
  assert.ok(stage?.clientEventLoopDelay.maxMs >= stage?.clientEventLoopDelay.p99Ms);
  assert.ok(stage?.routes["theme-home"].slowExamples[0].atMs >= 3000);
});

it("verifies the job created by a valid mixed workload", async () => {
  const result = await benchmark("mixed");
  assert.equal(result.code, 0, result.stderr);
  const verification = result.records.find(record => record.kind === "job-verification");
  assert.equal(verification?.complete, true);
  assert.equal(verification?.expected, 1);
  assert.equal(verification?.pagesChecked, 1);
  assert.match(result.enqueueTraces[0] ?? "", /^[0-9a-f-]{36}$/);
});

it("rejects an inline schedule acknowledgement that is not a boolean acceptance", async () => {
  const result = await benchmark("bad-receipt");
  assert.equal(result.code, 1);
  const stage = result.records.find(record => record.kind === "result");
  assert.equal(stage?.routes["schedule-inline"].examples[0].error, "invalid_schedule_receipt");
});

it("detects a second job with the same request ID on a later page", async () => {
  const result = await benchmark("duplicate-job");
  assert.equal(result.code, 1);
  const verification = result.records.find(record => record.kind === "job-verification");
  assert.equal(verification?.complete, false);
  assert.equal(verification?.duplicates, 1);
  assert.deepEqual(verification?.byStatus, { completed: 1, dead_letter: 1 });
});

it("fails if it cannot finish checking later pages within the verification budget", async () => {
  const result = await benchmark("slow-job-page");
  assert.equal(result.code, 1);
  const verification = result.records.find(record => record.kind === "job-verification");
  assert.equal(verification?.complete, false);
  assert.equal(verification?.pagesChecked, 1);
  assert.equal(verification?.error, "job_verification_time_budget");
});

it("keeps the request ID of a schedule trigger without a response", async () => {
  const result = await benchmark("slow-trigger");
  assert.equal(result.code, 1);
  const stage = result.records.find(record => record.kind === "result");
  const requestId = stage?.routes["schedule-enqueue"].examples[0].requestId;
  assert.match(requestId ?? "", /^[0-9a-f-]{36}$/);
  assert.equal(requestId, result.enqueueTraces[0]);
});
