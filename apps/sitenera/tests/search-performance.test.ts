import { openCache } from "@platform/cache/workers.ts";
import { createConfigService, configTables } from "@service/common/config/index.ts";
import { commitSearchSync, loadSearchSettings, googleConfigKey, bingConfigKey } from "@service/features/analytics/search-config.ts";
import "@service/app/background-modules.ts";
import { createServiceAppContext } from "@sitenera/service/scope.ts";
import { openBackgroundRuntime } from "@service/common/queue/open.ts";
import { queueTables } from "@service/common/queue/tables.ts";
import { scheduleTables } from "@service/common/schedule/tables.ts";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import test from "node:test";
import { createSqliteDatabase, loadSqliteConstructor } from "@platform/database/sqlite.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import { createCryptoService } from "@service/common/crypto/service.ts";
import { searchTables } from "@service/features/analytics/search-tables.ts";
import { saveBing } from "@service/features/analytics/bing-controller.ts";
import { syncBingReport, readBingReport } from "@service/features/analytics/bing-performance.ts";
import { landingPages, saveKeywords, saveSearch } from "@service/features/analytics/search-controller.ts";
import { json, type RequestContext } from "@service/common/route/controller.ts";
import { testDouble } from "./test-double.ts";
import { accountPurpose, readSearchReport, shiftDay, syncSearchReport } from "@service/features/analytics/search-performance.ts";
import { googleToken, parseAccount } from "@service/features/analytics/search-console.ts";

function cacheBinding() {
  const entries = new Map<string, string>();
  return {
    async get(key: string) { return entries.get(key) ?? null; },
    async put(key: string, value: string) { entries.set(key, value); },
    async delete(key: string) { entries.delete(key); },
  };
}

test("Google search sync authenticates, matches literal keywords, and retries without losing the previous report", async t => {
  const db = createSqliteDatabase(":memory:", await loadSqliteConstructor());
  t.after(() => db.close());
  db.execute(renderSqlSchema([...configTables, ...searchTables]));
  const config = createConfigService({ database: db, cache: await openCache({ SERVICE_CACHE: cacheBinding() }) });
  const secrets = createCryptoService({ appKey: crypto.randomUUID() });
  const privateKey = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" });
  const account = parseAccount(JSON.stringify({ type: "service_account", client_email: "test@example.com", private_key: privateKey }));
  assert.throws(() => parseAccount("{}"), /Invalid Google/);

  const keywords = ["sample (a)+", ...Array.from({length: 10}, (_, i) => "other " + i)];
  const form = { property: "sc-domain:example.com", country: "USA", device: "MOBILE", keywords, revision: 0,
    account: JSON.stringify({ type: "service_account", ...account }) };
  const request = (body: unknown, activeSecrets = secrets) => testDouble<RequestContext>({
    body, json, parse: (schema, value) => schema.parse(value), fail: (_status, code) => { throw new Error(code); },
    app: testDouble<RequestContext["app"]>({ database: async () => Object.assign(db, { names: [], db: () => db }), config: async () => config, crypto: async () => activeSecrets }),
  });
  const landingRequest = (page: string) => ({ ...request({}), query: { keyword: [keywords[0]!], page: [page] } });
  assert.equal((await landingPages(landingRequest("1"))).data.configured, false);
  const savedSettings = await saveSearch(request(form));
  assert.equal(savedSettings.data.country, "usa");
  assert.equal(savedSettings.data.configured, true);
  await assert.rejects(() => saveSearch(request(form)), /search_conflict/);
  const stored = await config.get(googleConfigKey);
  assert.equal(await config.getPublic(googleConfigKey), undefined);
  assert.ok(stored);
  assert.ok(!JSON.stringify(stored.value).includes("PRIVATE KEY"));
  const { encryptedAccount } = stored.value as { encryptedAccount: string };
  assert.deepEqual(JSON.parse(await secrets.decrypt(encryptedAccount, accountPurpose)), account);
  let failSecond = false;
  let invalidMetrics = false;
  let denyAuth = false;
  let clicks = 2;
  let lastAvailable = "";
  let noObservedDates = false;
  const fetcher = t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    if (url === "https://oauth2.googleapis.com/token") {
      if (denyAuth) return new Response(null, { status: 401 });
      const jwt = (options.body as URLSearchParams).get("assertion")!.split(".");
      assert.equal(JSON.parse(Buffer.from(jwt[1]!, "base64url").toString()).scope, "https://www.googleapis.com/auth/webmasters.readonly");
      return Response.json({ access_token: "test-token" });
    }
    assert.match(url, /sc-domain%3Aexample.com\/searchAnalytics\/query$/);
    const query = JSON.parse(String(options.body));
    const filters = query.dimensionFilterGroups[0]?.filters ?? [];
    assert.equal(query.dataState, "final");
    if (query.dimensions.join() === "date") {
      assert.deepEqual(filters, []);
      lastAvailable = shiftDay(query.endDate, -2);
      return Response.json({ rows: noObservedDates ? [] : [{ keys: [lastAvailable] }, { keys: [shiftDay(lastAvailable, -1)] }] });
    }
    if (query.dimensions[0] === "page") {
      assert.deepEqual(query.dimensions, ["page"]);
      assert.equal(query.aggregationType, "auto");
      assert.deepEqual(filters, [
        { dimension: "query", operator: "equals", expression: keywords[0] },
        { dimension: "country", operator: "equals", expression: "usa" },
        { dimension: "device", operator: "equals", expression: "MOBILE" },
      ]);
      assert.equal(query.rowLimit, 21);
      return Response.json({ rows: Array.from({ length: 21 - query.startRow }, (_, i) => ({
        keys: ["https://example.com/p/" + (query.startRow + i)], clicks: 2, impressions: 8, position: 3.5,
      })) });
    }
    if (query.dimensions.length === 1) return Response.json({ rows: [{ keys: ["untracked"] }] });
    assert.deepEqual(filters.slice(1).map((filter: { expression: string }) => filter.expression), ["usa", "MOBILE"]);
    if (!filters[0].expression.includes("sample")) return failSecond ? new Response(null, { status: 403 }) : Response.json({ rows: [{ keys: [query.endDate, "untracked"], clicks: 1, impressions: 3, position: 2 }] });
    const regex = new RegExp(filters[0].expression);
    assert.ok(regex.test(keywords[0]!));
    assert.ok(!regex.test("sample aaa"));
    return Response.json({ rows: [{ keys: [query.endDate, keywords[0]], clicks, impressions: invalidMetrics ? "unknown" : 8, position: 3.5 }] });
  });
  const first = (await landingPages(landingRequest("1"))).data;
  assert.equal(first.items.length, 20);
  assert.equal(first.hasMore, true);
  assert.deepEqual(first.items[0], { url: "https://example.com/p/0", clicks: 2, impressions: 8, ctr: 0.25, position: 3.5 });
  const second = (await landingPages(landingRequest("2"))).data;
  assert.equal(second.hasMore, false);
  assert.equal(second.items[0]?.url, "https://example.com/p/20");
  const initialConnection = await loadSearchSettings(config);
  assert.ok(initialConnection);
  const sync = () => syncSearchReport(db, config, secrets);
  await sync();
  await sync();
  const saved = await readSearchReport(db, config);
  assert.deepEqual(saved.daily.map(m => m.keyword), [keywords[0], "untracked"]);
  assert.equal(saved.to, lastAvailable);
  assert.equal(saved.from, shiftDay(lastAvailable, -27));
  assert.equal((await loadSearchSettings(config))?.throughDay, lastAvailable);
  assert.equal((await landingPages(landingRequest("1"))).data.to, lastAvailable);
  noObservedDates = true;
  await sync();
  assert.deepEqual(await readSearchReport(db, config), saved);
  noObservedDates = false;
  assert.deepEqual(saved.keywords, keywords);
  assert.ok(saved.syncedAt);
  assert.ok(!JSON.stringify(saved).includes(encryptedAccount));
  await commitSearchSync(db, config, initialConnection, {
    syncedAt: null, throughDay: null, error: "stale",
  }, [db.prepare("delete from analytics_search_days")]);
  assert.deepEqual(await readSearchReport(db, config), saved);
  invalidMetrics = true;
  await assert.rejects(sync, /invalid search statistics/);
  const invalid = await readSearchReport(db, config);
  assert.deepEqual(invalid.daily, saved.daily);
  assert.equal(invalid.syncedAt, saved.syncedAt);
  invalidMetrics = false;
  clicks = 5;
  failSecond = true;
  await assert.rejects(sync, /403/);
  const failed = await readSearchReport(db, config);
  assert.deepEqual(failed.daily, saved.daily);
  assert.equal(failed.syncedAt, saved.syncedAt);
  failSecond = false;
  await sync();
  const recovered = await readSearchReport(db, config);
  assert.equal(recovered.error, null);
  assert.equal(recovered.daily[0]?.clicks, 5);
  denyAuth = true;
  await assert.rejects(() => googleToken(account), /401/);
  denyAuth = false;
  await saveKeywords(request({ keywords: [], revision: 1 }));
  assert.equal((await readSearchReport(db, config)).syncedAt, recovered.syncedAt);
  await sync();
  assert.deepEqual((await readSearchReport(db, config)).daily.map(m => m.keyword), ["untracked"]);
  const previous = await readSearchReport(db, config);
  const nextSecrets = createCryptoService({ appKey: crypto.randomUUID() });
  await assert.rejects(() => syncSearchReport(db, config, nextSecrets), /Google saved credentials could not be decrypted/);
  assert.deepEqual((await readSearchReport(db, config)).daily, previous.daily);
  await saveSearch(request({ ...form, keywords: [], revision: previous.revision }, nextSecrets));
  await syncSearchReport(db, config, nextSecrets);
  assert.equal((await readSearchReport(db, config)).error, null);
  fetcher.mock.restore();
});

test("Bing shares tracked terms, isolates its weekly observations and retains them on upstream failure", async t => {
  const db = createSqliteDatabase(":memory:", await loadSqliteConstructor());
  t.after(() => db.close());
  db.execute(renderSqlSchema([...configTables, ...searchTables]));
  const config = createConfigService({ database: db, cache: await openCache({ SERVICE_CACHE: cacheBinding() }) });
  const secrets = createCryptoService({ appKey: crypto.randomUUID() });
  const request = (body: unknown, activeSecrets = secrets) => testDouble<RequestContext>({
    body, json, parse: (schema, value) => schema.parse(value), fail: (_status, code) => { throw new Error(code); },
    app: testDouble<RequestContext["app"]>({ database: async () => Object.assign(db, { names: [], db: () => db }), config: async () => config, crypto: async () => activeSecrets }),
  });
  const shared = { keywords: ["sample", "rare"], revision: 0 };
  await saveKeywords(request(shared));
  const site = "https://example.com/";
  const apiKey = crypto.randomUUID();
  const saved = await saveBing(request({ site, apiKey, revision: 0 }));
  assert.ok(saved.data.configured);
  assert.ok(!JSON.stringify(saved.data).includes(apiKey));
  const stored = await config.get(bingConfigKey);
  assert.equal(await config.getPublic(bingConfigKey), undefined);
  assert.ok(stored && !JSON.stringify(stored.value).includes(apiKey));
  const google = await readSearchReport(db, config);
  const time = Date.parse(google.to + "T07:00:00Z");
  let status = 200;
  let clicks = 5;
  t.mock.method(globalThis, "fetch", async (url: URL) => {
    assert.equal(url.origin + url.pathname, "https://ssl.bing.com/webmaster/api.svc/json/GetQueryStats");
    assert.equal(url.searchParams.get("siteUrl"), site);
    assert.equal(url.searchParams.get("apikey"), apiKey);
    if (status !== 200) return new Response(null, { status });
    const row = { Date: "/Date(" + time + "-0700)/", Clicks: clicks, Impressions: 27, AvgImpressionPosition: 4.5 };
    return Response.json({ d: [{ ...row, Query: "sample" }, { ...row, Query: "packing" }] });
  });
  await syncBingReport(db, config, secrets);
  clicks = 7;
  await syncBingReport(db, config, secrets);
  const bing = await readBingReport(db, config);
  assert.deepEqual(bing.weekly, ["packing", "sample"].map(keyword => ({ day: google.to, keyword, clicks: 7, impressions: 27, position: 4.5 })));
  assert.deepEqual(await readSearchReport(db, config), google);
  status = 403;
  await assert.rejects(() => syncBingReport(db, config, secrets), /HTTP 403/);
  const failed = await readBingReport(db, config);
  assert.deepEqual(failed.weekly, bing.weekly);
  assert.equal(failed.syncedAt, bing.syncedAt);
  assert.equal((await readSearchReport(db, config)).error, null);
  await saveKeywords(request({ ...shared, revision: 1, keywords: [] }));
  status = 200;
  await syncBingReport(db, config, secrets);
  assert.deepEqual((await readBingReport(db, config)).weekly.map(m => m.keyword), ["packing", "sample"]);
  const previous = await readBingReport(db, config);
  const nextSecrets = createCryptoService({ appKey: crypto.randomUUID() });
  await assert.rejects(() => syncBingReport(db, config, nextSecrets), /Bing saved credentials could not be decrypted/);
  assert.deepEqual((await readBingReport(db, config)).weekly, previous.weekly);
  await saveBing(request({ site, apiKey, revision: previous.revision }, nextSecrets));
  await syncBingReport(db, config, nextSecrets);
  assert.equal((await readBingReport(db, config)).error, null);
});

test("report schedules submit one persistent job per provider and scheduled instant, even after replay", async t => {
  const db = createSqliteDatabase(":memory:", await loadSqliteConstructor());
  t.after(() => db.close());
  db.execute(renderSqlSchema([...queueTables, ...scheduleTables]));
  const messages: unknown[] = [];
  const app = createServiceAppContext({
    deployment: "workers", mode: "test", database: db,
    environment: { SERVICE_CACHE: cacheBinding(), APP_KEY: crypto.randomUUID(), QUEUE: { async send(body: unknown) { messages.push(body); } } },
  });
  const runtime = await openBackgroundRuntime(app);
  const scheduledAt = "2026-11-16T09:10:00.000Z";
  const trigger = async (schedule: string, at = scheduledAt) => {
    const run = await runtime.schedule.trigger({ schedule, scheduledAt: at, triggerSource: "cron", traceId: crypto.randomUUID() });
    assert.equal(run.accepted, true);
  };
  const google = "analytics.search-performance";
  await trigger(google);
  await trigger("analytics.bing-performance");
  assert.equal(messages.length, 2);
  db.execute(renderSqlSchema([...configTables, ...searchTables]));
  for (const message of messages) {
    assert.deepEqual(await runtime.consume(message, { attempt: 1 }), { status: "completed" });
  }
  await db.prepare("update schedule_runs set status='consume_failed' where schedule_key=?").bind(google).run();
  await trigger(google);
  assert.equal(messages.length, 2);
  await trigger(google, "2026-11-17T09:10:00.000Z");
  assert.equal(messages.length, 3);
  const rows = await db.prepare("select payload, status from queue_job_records order by idempotency_key").all<{ payload: string; status: string }>();
  assert.deepEqual(rows.results.map(row => [JSON.parse(row.payload).provider, row.status]), [
    ["bing", "completed"], ["google", "completed"], ["google", "dispatched"],
  ]);
});
