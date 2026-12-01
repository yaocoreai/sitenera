import { DuckDBInstance } from "@duckdb/node-api";
import assert from "node:assert/strict";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { RequestContext } from "@service/common/route/controller.ts";
import { siteTrafficDataset } from "@service/features/analytics/dataset.ts";
import { readAnalyticsHistory } from "@service/features/analytics/history.ts";
import { archiveDuckDB } from "../scripts/sync/duckdb-archive.ts";
import { publishArchivePages } from "../scripts/sync/publish-history.ts";

test("preserves historical timestamps and exposes verified pages through the admin handler", async () => {
  const directory = await mkdtemp(join(tmpdir(), "history-test-"));
  try {
    const source = join(directory, "source.duckdb");
    const snapshot = join(directory, "history.duckdb");
    const instance = await DuckDBInstance.create(source);
    try {
      const connection = await instance.connect();
      try {
        const strings = siteTrafficDataset.strings.map((_, index) => `blob${index + 1} varchar default ''`);
        const numbers = siteTrafficDataset.numbers.map((_, index) => `double${index + 1} double default 0`);
        await connection.run(`create table site_traffic_v2 (ts timestamp, index1 varchar, ${[...strings, ...numbers].join(",")})`);
        await connection.run("insert into site_traffic_v2 (ts, index1, blob1) select timestamp '2026-11-25 12:00:00.123456', 'site', 'pageview' from range(51)");
        await connection.run("insert into site_traffic_v2 (ts, index1, blob1) values (timestamp '2026-11-26 00:00:00', 'site', 'pageview')");
      } finally {
        connection.closeSync();
      }
    } finally {
      instance.closeSync();
    }
    const archived = await archiveDuckDB(source, snapshot);
    assert.equal((await stat(snapshot)).mode & 0o777, 0o600);
    await assert.rejects(archiveDuckDB(source, snapshot), /already exists/);

    const objects = new Map<string, string>();
    const bucket = {
      async put(key: string, value: BodyInit | null) {
        objects.set(key, await new Response(value).text());
        return {};
      },
      async get(key: string) {
        const value = objects.get(key);
        return value === undefined ? null : { key, body: new Response(value).body };
      },
      async delete() {},
      async list() { return { objects: [], truncated: false }; },
    };
    assert.deepEqual(await publishArchivePages(snapshot, bucket), { revision: archived.sha256, days: 2, count: 52 });
    assert.equal([...objects.keys()].at(-1), "site-traffic/manifest.json");

    const context = {
      app: { platform: { environment: { TELEMETRY_HISTORY: bucket } } },
      query: { day: ["2026-11-25"], page: ["2"] },
      header(name: string, value: string) {
        assert.equal(name, "Cache-Control");
        assert.equal(value, "private, no-store");
      },
      json: (response: unknown) => response,
    };
    const response = await readAnalyticsHistory(context as unknown as RequestContext) as unknown as {
      available: boolean;
      pages: number;
      rows: { timestamp: string; event: string }[];
    };
    assert.equal(response.available, true);
    assert.equal(response.pages, 2);
    assert.equal(response.rows.length, 1);
    assert.equal(response.rows[0].timestamp, "2026-11-25 12:00:00.123456");
    assert.equal(response.rows[0].event, "pageview");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
