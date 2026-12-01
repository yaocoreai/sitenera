import assert from "node:assert/strict";
import test from "node:test";
import type { Database } from "@platform/capability/contracts.ts";
import type { TelemetryEngine } from "@platform/telemetry/engine.ts";
import { readAnalyticsOverview } from "@service/features/analytics/report.ts";

test("analytics reports stay within the Workers Free external subrequest budget", async () => {
  const database = {
    prepare(sql: string) {
      return {
        bind() { return this; },
        async first() { return sql.includes("analytics_settings") ? { consent: "required", timezone: "America/New_York", revision: 1 } : null; },
        async all() { return { results: [] }; },
      };
    },
  } as unknown as Database;
  for (const span of [1, 7, 30, 90]) {
    let queries = 0;
    const telemetry: TelemetryEngine = {
      kind: "cloudflare", accuracy: "estimated",
      async write() { return 0; },
      async maintain() { return { strategy: "backend-managed", deleted: 0 }; },
      async deleteIndex() {},
      async close() {},
      async query(_dataset, query) {
        queries += 1;
        assert.ok(queries <= 45, "leave room for other external requests");
        const grouped = query.groupBy?.length || query.groupByDay;
        return { rows: grouped ? [] : [Object.fromEntries(query.select.map((item) => [item.alias, 1]))], sampled: false, accuracy: "estimated" };
      },
    };
    const to = new Date().toISOString().slice(0, 10);
    const from = new Date(Date.parse(`${to}T12:00:00Z`) - (span - 1) * 86400000).toISOString().slice(0, 10);
    const report = await readAnalyticsOverview(database, telemetry, { from, to });
    assert.equal(report.note, undefined);
    assert.equal(report.series.length, span);
  }
});
