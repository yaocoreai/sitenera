import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { DuckDBInstance } from "@duckdb/node-api";
import { openCloudflareTelemetry } from "@platform/telemetry/cloudflare.ts";
import { duckdbLockIdleMs, openDuckDBTelemetry } from "@platform/telemetry/duckdb.ts";
import { assertTelemetryWriteSize, telemetryBindingName, telemetryDatasetName } from "@platform/telemetry/definition.ts";
import { compileTelemetryQuery, fieldColumns, readTelemetryRows } from "@platform/telemetry/query.ts";
import { openSocketTelemetry } from "@platform/telemetry/socket.ts";
import { siteTrafficDataset } from "@service/features/analytics/dataset.ts";

describe("telemetry field mapping", () => {
  it("maps names to index, blob, and double slots", () => {
    const columns = fieldColumns(siteTrafficDataset);
    assert.equal(columns.get("siteId"), "index1");
    assert.equal(columns.get("event"), "blob1");
    assert.equal(columns.get("pageviewId"), "blob4");
    assert.equal(columns.get("engagementMs"), "double1");
    assert.equal(columns.get("entryId"), "blob6");
    assert.equal(columns.get("locale"), "blob16");
    assert.equal(columns.get("day"), "double9");
    assert.equal(telemetryDatasetName(siteTrafficDataset), "site_traffic_v2");
    assert.equal(telemetryBindingName(siteTrafficDataset), "TELEMETRY_SITE_TRAFFIC_V2");
    const sql = compileTelemetryQuery(siteTrafficDataset, "site_traffic_v1", {
      select: [{ aggregate: "countDistinct", field: "pageviewId", alias: "pageviews" }],
      where: [{ field: "siteId", op: "eq", value: "site" }, { field: "event", op: "eq", value: "page_view" }],
      groupBy: ["path"],
      limit: 20,
    }, "cloudflare");
    assert.match(sql, /index1 = 'site'/);
    assert.match(sql, /blob1 = 'page_view'/);
    assert.match(sql, /count\(distinct blob4\)/);
    assert.match(sql, /max\(_sample_interval\)/);
    const weighted = compileTelemetryQuery(siteTrafficDataset, "site_traffic_v2", {
      select: [
        { aggregate: "sum", field: "engagementMs", alias: "engagementMs" },
        { aggregate: "countDistinct", field: "pageviewId", alias: "sessions", where: { field: "pageSequence", op: "eq", value: 1 } },
      ],
    }, "cloudflare");
    assert.match(weighted, /sum\(_sample_interval \* double1\) AS engagementMs/);
    assert.match(weighted, /count\(distinct if\(double2 = 1, blob4, ''\)\) - max\(if\(double2 = 1, 0, 1\)\) \* \(1 - max\(if\(\(double2 = 1\) AND blob4 = '', 1, 0\)\)\) AS sessions/);
    const capped = compileTelemetryQuery(siteTrafficDataset, "site_traffic_v2", {
      select: [{ aggregate: "count", alias: "points" }],
      limit: 1000,
    }, "duckdb");
    assert.match(capped, /LIMIT 1000/);
    assert.doesNotMatch(compileTelemetryQuery(siteTrafficDataset, "site_traffic_v2", {
      select: [{ aggregate: "count", alias: "points" }],
    }, "duckdb"), /LIMIT/);
    assert.throws(() => compileTelemetryQuery(siteTrafficDataset, "site_traffic_v2", {
      select: [{ aggregate: "count", alias: "points" }],
      limit: 1001,
    }, "duckdb"), /Invalid telemetry limit/);
    assert.throws(() => compileTelemetryQuery(siteTrafficDataset, "site_traffic_v2", {
      select: [{ aggregate: "count", alias: "points" }],
      limit: 0,
    }, "duckdb"), /Invalid telemetry limit/);
  });

  it("compiles UTC second boundaries accepted by the Cloudflare SQL API", () => {
    const sql = (value: string, op: "eq" | "gte" | "lt" = "gte") => compileTelemetryQuery(siteTrafficDataset, "site_traffic_v2", {
      select: [{ aggregate: "count", alias: "points" }], where: [{ field: "timestamp", op, value }],
    }, "cloudflare");
    assert.match(sql("2026-11-04T00:00:00.000+08:00"), /timestamp >= toDateTime\('2026-11-03 16:00:00', 'UTC'\)/);
    assert.match(sql("2026-11-04T00:00:00.000+08:00"), /SELECT sum\(_sample_interval\) AS points/);
    assert.match(compileTelemetryQuery(siteTrafficDataset, "site_traffic_v2", {
      select: [{ aggregate: "count", alias: "points" }],
    }, "duckdb"), /SELECT count\(\*\) AS points/);
    assert.match(sql("2026-11-03 16:00:00"), /toDateTime\('2026-11-03 16:00:00', 'UTC'\)/);
    assert.match(sql("2026-11-03T16:00:00.500Z"), /timestamp >= toDateTime\('2026-11-03 16:00:01', 'UTC'\)/);
    assert.match(sql("2026-11-03T16:00:00.500Z", "lt"), /timestamp < toDateTime\('2026-11-03 16:00:01', 'UTC'\)/);
    assert.match(sql("2026-11-03T16:00:00.500Z", "eq"), /WHERE 0 = 1/);
    assert.throws(() => sql("invalid"), /Invalid telemetry timestamp/);
  });

  it("keeps SQL-weighted totals and sample distinct counts unchanged", () => {
    const read = readTelemetryRows([{
      pageviews: 2,
      sessions: 12,
      engagementMs: 14,
      __sample_interval: 10,
    }], [
      { aggregate: "countDistinct", field: "pageviewId", alias: "pageviews" },
      { aggregate: "count", alias: "sessions" },
      { aggregate: "sum", field: "engagementMs", alias: "engagementMs" },
    ], true);
    assert.equal(read.sampled, true);
    assert.deepEqual(read.rows[0], { pageviews: 2, sessions: 12, engagementMs: 14 });
  });

  it("reads a sampled SQL API response", async () => {
    const original = globalThis.fetch;
    let sql = "";
    globalThis.fetch = async (_url, init) => {
      sql = String(init?.body ?? "");
      return new Response(JSON.stringify({ data: [{ pageviews: 2, __sample_interval: 8 }] }), { status: 200 });
    };
    try {
      const telemetry = openCloudflareTelemetry({ TELEMETRY_ACCOUNT_ID: "account", TELEMETRY_API_TOKEN: "token" });
      const result = await telemetry.query(siteTrafficDataset, {
        select: [{ aggregate: "countDistinct", field: "pageviewId", alias: "pageviews" }],
      });
      assert.equal(result.sampled, true);
      assert.equal(result.rows[0]?.pageviews, 2);
      assert.match(sql, /max\(_sample_interval\)/);
    } finally {
      globalThis.fetch = original;
    }
  });

  it("returns zeros when the dataset has not been created", async () => {
    const original = globalThis.fetch;
    globalThis.fetch = async () => new Response("dataset site_traffic_v1 does not exist", { status: 400 });
    try {
      const telemetry = openCloudflareTelemetry({ TELEMETRY_ACCOUNT_ID: "account", TELEMETRY_API_TOKEN: "token" });
      const result = await telemetry.query(siteTrafficDataset, {
        select: [{ aggregate: "count", alias: "points" }],
      });
      assert.equal(result.unavailable, undefined);
      assert.deepEqual(result.rows, []);
    } finally {
      globalThis.fetch = original;
    }
  });

  it("keeps a platform subrequest limit on the query result", async () => {
    const original = globalThis.fetch;
    const query = {
      select: [{ aggregate: "count" as const, alias: "points" }],
    };
    const telemetry = openCloudflareTelemetry({ TELEMETRY_ACCOUNT_ID: "account", TELEMETRY_API_TOKEN: "token" });
    globalThis.fetch = async () => {
      throw new Error("Too many subrequests");
    };
    try {
      const thrown = await telemetry.query(siteTrafficDataset, query);
      assert.equal(thrown.unavailable, "Telemetry query failed");
      assert.equal(thrown.platformLimit, "Too many subrequests");
      assert.deepEqual(thrown.rows, []);
      globalThis.fetch = async () => new Response("too many requests", { status: 429 });
      const rejected = await telemetry.query(siteTrafficDataset, query);
      assert.equal(rejected.unavailable, "Telemetry query failed");
      assert.equal(rejected.platformLimit, "too many requests");
      globalThis.fetch = async () => {
        throw new Error("network down");
      };
      const failed = await telemetry.query(siteTrafficDataset, query);
      assert.equal(failed.unavailable, "Telemetry query failed");
      assert.equal(failed.platformLimit, undefined);
      assert.deepEqual(failed.rows, []);
    } finally {
      globalThis.fetch = original;
    }
  });

  it("writes Cloudflare points without a timestamp", async () => {
    const written: { indexes?: string[]; blobs?: string[]; doubles?: number[] }[] = [];
    const telemetry = openCloudflareTelemetry({
      TELEMETRY_SITE_TRAFFIC_V2: {
        writeDataPoint(value: { indexes?: string[]; blobs?: string[]; doubles?: number[] }) {
          written.push(value);
        },
      },
    });
    const count = await telemetry.write(siteTrafficDataset, [{
      timestamp: new Date("2026-06-14T00:01:00.900Z"),
      index: "site",
      strings: {
        event: "page_view",
        pageviewId: "view-1",
        path: "/pricing",
        entryId: "00000000-0000-4000-8000-0000000000ae",
        locale: "en",
      },
      numbers: { pageSequence: 1, day: 20260614, sessionStartDay: 20260614 },
    }]);
    assert.equal(count, 1);
    assert.equal(written.length, 1);
    assert.equal("timestamp" in written[0], false);
    assert.deepEqual(written[0].indexes, ["site"]);
    assert.equal(written[0].blobs?.length, 19);
    assert.equal(written[0].doubles?.length, 10);
    assert.equal(written[0].blobs?.[0], "page_view");
    assert.equal(written[0].blobs?.[3], "view-1");
    assert.equal(written[0].blobs?.[4], "/pricing");
    assert.equal(written[0].blobs?.[5], "00000000-0000-4000-8000-0000000000ae");
    assert.equal(written[0].blobs?.[15], "en");
    assert.equal(written[0].blobs?.[16], "");
    assert.equal(written[0].doubles?.[1], 1);
    assert.equal(written[0].doubles?.[8], 20260614);
    assert.equal(written[0].doubles?.[9], 20260614);
  });

  it("leaves Cloudflare retention to the backend", async () => {
    const telemetry = openCloudflareTelemetry({ TELEMETRY_ACCOUNT_ID: "account", TELEMETRY_API_TOKEN: "token" });
    const removed = await telemetry.maintain([siteTrafficDataset], new Date("2026-06-15T12:00:00Z"));
    assert.deepEqual(removed, { strategy: "backend-managed", deleted: 0 });
  });
});

describe("duckdb telemetry", () => {
  it("delivers a point once when the telemetry socket comes back online", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-telemetry-socket-"));
    const path = join(directory, "telemetry.sock");
    let writes = 0;
    const server = createServer(async (req, res) => {
      for await (const _chunk of req) { /* Drain the request body before replying. */ }
      writes += 1;
      res.end("1");
    });
    try {
      const telemetry = openSocketTelemetry(path);
      const pending = telemetry.write(siteTrafficDataset, [point(new Date(), "page_view", "native")]);
      await delay(150);
      await new Promise<void>((resolve) => server.listen(path, resolve));
      assert.equal(await pending, 1);
      assert.equal(writes, 1);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("keeps imported sample weights and writes native points with weight one", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-telemetry-import-"));
    const path = join(directory, "telemetry.duckdb");
    const time = new Date("2026-11-30T00:00:00Z");
    const original = await openDuckDBTelemetry(path);
    try {
      await original.write(siteTrafficDataset, [point(time, "page_view", "imported")]);
      await original.close();
      const database = await DuckDBInstance.create(path);
      const connection = await database.connect();
      try {
        await connection.run("ALTER TABLE site_traffic_v2 ADD COLUMN _sample_interval INTEGER DEFAULT 1");
        await connection.run("UPDATE site_traffic_v2 SET _sample_interval=3, double1=20");
      } finally {
        connection.closeSync();
        database.closeSync();
      }
      const telemetry = await openDuckDBTelemetry(path);
      try {
        await telemetry.write(siteTrafficDataset, [point(time, "page_view", "native")]);
        assert.deepEqual(await telemetry.query(siteTrafficDataset, {
          select: [
            { aggregate: "count", alias: "hits" },
            { aggregate: "sum", field: "engagementMs", alias: "duration" },
            { aggregate: "countDistinct", field: "pageviewId", alias: "uniqueViews" },
          ],
        }), { rows: [{ hits: 4, duration: 60, uniqueViews: 2 }], sampled: true, accuracy: "estimated" });
      } finally {
        await telemetry.close();
      }
    } finally {
      await original.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("groups UTC timestamps by local calendar day across daylight saving changes", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-telemetry-days-"));
    const telemetry = await openDuckDBTelemetry(join(directory, "telemetry.duckdb"));
    try {
      await telemetry.write(siteTrafficDataset, [
        point(new Date("2026-11-01T03:59:59Z"), "page_view", "before-midnight"),
        point(new Date("2026-11-01T04:00:00Z"), "page_view", "midnight"),
        point(new Date("2026-11-01T05:30:00Z"), "page_view", "first-one"),
        point(new Date("2026-11-01T06:30:00Z"), "page_view", "second-one"),
        point(new Date("2026-11-02T04:59:59Z"), "page_view", "before-next-day"),
        point(new Date("2026-11-02T05:00:00Z"), "page_view", "next-day"),
      ]);
      const query = {
        select: [{ aggregate: "count" as const, alias: "points" }],
        groupByDay: { alias: "calendarDay", timeZone: "America/New_York" },
        orderBy: { alias: "calendarDay", direction: "asc" as const },
      };
      const result = await telemetry.query(siteTrafficDataset, query);
      assert.deepEqual(result.rows, [
        { calendarDay: "2026-10-31", points: 1 },
        { calendarDay: "2026-11-01", points: 4 },
        { calendarDay: "2026-11-02", points: 1 },
      ]);
      const sql = compileTelemetryQuery(siteTrafficDataset, "site_traffic_v2", query, "cloudflare");
      assert.match(sql, /formatDateTime\(timestamp, '%Y-%m-%d', 'America\/New_York'\) AS calendarDay/);
      assert.match(sql, /GROUP BY calendarDay/);
      const withoutClosedDay = {
        ...query,
        excludeTimeRanges: [{ start: "2026-11-01 04:00:00", end: "2026-11-02 05:00:00" }],
      };
      assert.deepEqual((await telemetry.query(siteTrafficDataset, withoutClosedDay)).rows, [
        { calendarDay: "2026-10-31", points: 1 },
        { calendarDay: "2026-11-02", points: 1 },
      ]);
      assert.match(compileTelemetryQuery(siteTrafficDataset, "site_traffic_v2", withoutClosedDay, "cloudflare"),
        /NOT \(timestamp >= toDateTime\('2026-11-01 04:00:00', 'UTC'\) AND timestamp < toDateTime\('2026-11-02 05:00:00', 'UTC'\)\)/);
    } finally {
      await telemetry.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("queries exact points and deletes rows older than 90 days", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-telemetry-"));
    const telemetry = await openDuckDBTelemetry(join(directory, "telemetry.duckdb"));
    try {
      const now = new Date("2026-06-15T12:00:00Z");
      await telemetry.write(siteTrafficDataset, [
        point(new Date("2026-06-14T00:01:00Z"), "page_view", "view-1"),
        point(new Date("2026-06-14T00:02:00Z"), "engagement", "view-1"),
        point(new Date("2026-01-01T00:00:00Z"), "page_view", "old"),
        point(new Date("2026-03-17T11:59:59Z"), "page_view", "before-cutoff"),
        point(new Date("2026-03-17T12:00:00Z"), "page_view", "at-cutoff"),
        point(new Date("2026-03-17T12:00:00.900Z"), "page_view", "cutoff-millis"),
      ]);
      const views = await telemetry.query(siteTrafficDataset, {
        select: [{ aggregate: "countDistinct", field: "pageviewId", alias: "pageviews" }],
        where: [
          { field: "siteId", op: "eq", value: "site" },
          { field: "event", op: "eq", value: "page_view" },
          { field: "timestamp", op: "gte", value: "2026-06-14 00:00:00" },
          { field: "timestamp", op: "lt", value: "2026-06-15 00:00:00" },
        ],
      });
      assert.equal(views.rows[0]?.pageviews, 1);
      const removed = await telemetry.maintain([siteTrafficDataset], now);
      assert.equal(removed.strategy, "application");
      assert.equal(removed.deleted, 2);
      const atCutoff = await telemetry.query(siteTrafficDataset, {
        select: [{ aggregate: "count", alias: "points" }],
        where: [
          { field: "siteId", op: "eq", value: "site" },
          { field: "timestamp", op: "gte", value: "2026-03-17 12:00:00" },
          { field: "timestamp", op: "lt", value: "2026-03-17 12:00:01" },
        ],
      });
      const beforeCutoff = await telemetry.query(siteTrafficDataset, {
        select: [{ aggregate: "count", alias: "points" }],
        where: [
          { field: "siteId", op: "eq", value: "site" },
          { field: "timestamp", op: "gte", value: "2026-03-17 11:59:59" },
          { field: "timestamp", op: "lt", value: "2026-03-17 12:00:00" },
        ],
      });
      assert.equal(atCutoff.rows[0]?.points, 2);
      assert.equal(beforeCutoff.rows[0]?.points, 0);
      const afterHalf = await telemetry.query(siteTrafficDataset, {
        select: [{ aggregate: "count", alias: "points" }],
        where: [
          { field: "siteId", op: "eq", value: "site" },
          { field: "timestamp", op: "gte", value: "2026-03-17 12:00:00.500" },
          { field: "timestamp", op: "lt", value: "2026-03-17 12:00:01" },
        ],
      });
      assert.equal(afterHalf.rows[0]?.points, 0);
      await telemetry.deleteIndex(siteTrafficDataset, "site");
      const after = await telemetry.query(siteTrafficDataset, {
        select: [{ aggregate: "count", alias: "points" }],
        where: [{ field: "siteId", op: "eq", value: "site" }],
      });
      assert.equal(after.rows[0]?.points, 0);
      await assert.rejects(
        () => telemetry.write(siteTrafficDataset, Array.from({ length: 251 }, (_, index) => point(now, "page_view", `extra-${index}`))),
        /250/,
      );
      assert.throws(() => assertTelemetryWriteSize(251), /250/);
      assert.doesNotThrow(() => assertTelemetryWriteSize(0));
      assert.doesNotThrow(() => assertTelemetryWriteSize(250));
      assert.throws(() => assertTelemetryWriteSize(-1), /250/);
      assert.throws(() => assertTelemetryWriteSize(1.5), /250/);
    } finally {
      await telemetry.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("releases the duckdb file after the queue is idle", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-telemetry-lock-"));
    const path = join(directory, "telemetry.duckdb");
    const telemetry = await openDuckDBTelemetry(path);
    try {
      await telemetry.write(siteTrafficDataset, [point(new Date("2026-06-14T00:01:00Z"), "page_view", "held")]);
      await new Promise((resolve) => setTimeout(resolve, duckdbLockIdleMs + 800));
      const child = await runLockProbe(path);
      assert.equal(child.code, 0, child.stderr || child.stdout);
      const after = await telemetry.query(siteTrafficDataset, {
        select: [{ aggregate: "count", alias: "points" }],
        where: [{ field: "siteId", op: "eq", value: "site" }],
      });
      assert.equal(after.rows[0]?.points, 0);
    } finally {
      await telemetry.close();
      await rm(directory, { recursive: true, force: true });
    }
  });
});

function runLockProbe(path: string) {
  const root = fileURLToPath(new URL("../../..", import.meta.url));
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(process.execPath, ["--import", "./apps/sitenera/tests/register-alias.mjs", "-e", `
      import { openDuckDBTelemetry } from "./packages/platform/telemetry/duckdb.ts";
      import { siteTrafficDataset } from "./packages/service/features/analytics/dataset.ts";
      const engine = await openDuckDBTelemetry(process.env.TELEMETRY_LOCK_PATH);
      await engine.deleteIndex(siteTrafficDataset, "site");
      await engine.close();
    `], {
      cwd: root,
      env: { ...process.env, TELEMETRY_LOCK_PATH: path },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

function point(timestamp: Date, event: string, pageviewId: string) {
  return {
    timestamp,
    index: "site",
    strings: { event, pageviewId, path: "/pricing" },
    numbers: { engagementMs: event === "engagement" ? 1500 : 0, pageSequence: 1 },
  };
}
