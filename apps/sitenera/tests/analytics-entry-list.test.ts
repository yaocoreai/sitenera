import { applicationDatabaseSchema } from "../../../database/schema.ts";
import { createCmsModuleService } from "@service/features/cms/module/service.ts";
import { createCmsSiteService } from "@service/features/cms/site/service.ts";
import { installEntityFixture } from "./cms-entity-fixture.ts";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSqliteDatabase, loadSqliteConstructor } from "../../../packages/platform/database/sqlite.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import type { Database } from "@platform/capability/contracts.ts";
import { analyticsTables } from "../../../packages/service/features/analytics/tables.ts";
import { readAnalyticsOverview } from "../../../packages/service/features/analytics/report.ts";
import type { TelemetryEngine } from "../../../packages/platform/telemetry/engine.ts";

test("analytics overview lists every stored entry instead of folding the 101st", async () => {
  const directory = await mkdtemp(join(tmpdir(), "sitenera-analytics-entries-"));
  const Sqlite = await loadSqliteConstructor();
  const database = createSqliteDatabase(join(directory, "analytics.sqlite"), Sqlite);
  database.execute(renderSqlSchema(analyticsTables));
  const now = "2020-02-01T00:00:00.000Z";
  await database.prepare(
    "insert into analytics_settings (id, consent, timezone, revision, created_at, updated_at) values ('default', 'exempt', 'UTC', 1, ?, ?)",
  ).bind(now, now).run();
  await database.prepare(
    `insert into analytics_rollups (
      id, grain, period_start, timezone, dimension_type, dimension_key,
      pageviews, sessions, engaged_sessions, new_visitors, engagement_ms, unique_users,
      users_available, sampled, final, totals_applied, created_at, updated_at
    ) values (?, 'day', '2020-04-01', 'UTC', 'site', '', 101, 0, 0, 0, 0, 0, 1, 0, 1, 1, ?, ?)`,
  ).bind(crypto.randomUUID(), now, now).run();
  for (let index = 0; index < 101; index += 1) {
    await database.prepare(
      `insert into analytics_rollups (
        id, grain, period_start, timezone, dimension_type, dimension_key,
        pageviews, sessions, engaged_sessions, new_visitors, engagement_ms, unique_users,
        users_available, sampled, final, totals_applied, created_at, updated_at
      ) values (?, 'day', '2020-04-01', 'UTC', 'entry', ?, ?, 0, 0, 0, 0, 0, 0, 0, 1, 1, ?, ?)`,
    ).bind(crypto.randomUUID(), `/e/${index}`, index === 0 ? 1 : 10, now, now).run();
  }
  await database.prepare(
    `insert into analytics_rollups (
      id, grain, period_start, timezone, dimension_type, dimension_key,
      pageviews, sessions, engaged_sessions, new_visitors, engagement_ms, unique_users,
      users_available, sampled, final, totals_applied, created_at, updated_at
    ) values (?, 'day', '2020-04-01', 'UTC', 'entry', '__other__', 7, 0, 0, 0, 0, 0, 0, 0, 1, 1, ?, ?)`,
  ).bind(crypto.randomUUID(), now, now).run();
  try {
    const report = await readAnalyticsOverview(database as Database, idleTelemetry(), { siteId: "site", from: "2020-04-01", to: "2020-04-01" });
    const named = report.pages.filter((row) => row.key !== "__other__");
    assert.equal(report.scope, "rollup");
    assert.equal(named.length, 101);
    assert.equal(named.find((row) => row.key === "/e/0")?.pageviews, 1);
    assert.equal(report.pages.at(-1)?.key, "__other__");
    assert.equal(report.pages.at(-1)?.pageviews, 7);
  } finally {
    database.close();
    await rm(directory, { recursive: true, force: true });
  }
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

test("analytics overview resolves labels across D1's 100 parameter limit", async () => {
  const directory = await mkdtemp(join(tmpdir(), "sitenera-analytics-labels-"));
  const Sqlite = await loadSqliteConstructor();
  const database = createSqliteDatabase(join(directory, "analytics.sqlite"), Sqlite);
  database.execute(renderSqlSchema(applicationDatabaseSchema));
  await createCmsSiteService(database).create({ defaultLocale: "en", supportedLocales: ["en"], defaultCurrency: "usd" });
  const module = await createCmsModuleService(database).create("site", { key: "article", name: "Article", type: "model" });
  await installEntityFixture(database, module.id, { key: module.key, entryProperties: [{ key: "title", type: "text", summary: "title" }] });
  const now = "2020-02-01T00:00:00.000Z";
  await database.prepare("insert into analytics_settings (id, consent, timezone, revision, created_at, updated_at) values ('default', 'exempt', 'UTC', 1, ?, ?)").bind(now, now).run();
  const ids = Array.from({ length: 205 }, () => crypto.randomUUID());
  for (const [index, id] of ids.entries()) {
    await database.prepare(`insert into analytics_rollups (id, grain, period_start, timezone, dimension_type, dimension_key, pageviews, sessions, engaged_sessions, new_visitors, engagement_ms, unique_users, users_available, sampled, final, totals_applied, created_at, updated_at) values (?, 'day', '2020-04-01', 'UTC', 'entry', ?, 1, 0, 0, 0, 0, 0, 0, 0, 1, 1, ?, ?)`).bind(crypto.randomUUID(), id, now, now).run();
    await database.prepare("insert into cms_entry_article(id,module_id,status,created_at,updated_at,field_title) values (?,?,'active',?,?,?)").bind(id, module.id, now, now, `Page ${index}`).run();
  }
  const limited = new Proxy(database, {
    get(target, property, receiver) {
      if (property !== "prepare") return Reflect.get(target, property, receiver);
      return (sql: string) => {
        const statement = target.prepare(sql);
        return new Proxy(statement, {
          get(inner, key, innerReceiver) {
            if (key !== "bind") return Reflect.get(inner, key, innerReceiver);
            return (...values: unknown[]) => {
              assert.ok(values.length <= 100, `D1 parameter limit exceeded: ${values.length}`);
              return inner.bind(...values);
            };
          },
        });
      };
    },
  });
  try {
    const report = await readAnalyticsOverview(limited, idleTelemetry(), { siteId: "site", from: "2020-04-01", to: "2020-04-01" });
    assert.equal(report.pages.length, 205);
    assert.equal(report.pages.find((row) => row.key === ids[0])?.label, "Page 0");
    assert.equal(report.pages.find((row) => row.key === ids[204])?.label, "Page 204");
  } finally {
    database.close();
    await rm(directory, { recursive: true, force: true });
  }
});
