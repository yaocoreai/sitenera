import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import test from "node:test";
import type { Cache } from "@platform/cache/contracts.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import { createSqliteDatabase, loadSqliteConstructor } from "@platform/database/sqlite.ts";
import { appAI } from "@service/app/ai.ts";
import { appMiddlewares, appScopeMiddlewares } from "@service/app/middlewares.ts";
import { appRouteModules } from "@service/app/route-modules.ts";
import { createAIService } from "@service/common/ai/index.ts";
import { defineServiceApplication } from "@service/common/app/application.ts";
import { openServiceRuntime } from "@service/common/app/entry.ts";
import { issueAccess, openSession } from "@service/common/auth/issue.ts";
import { createAuthService } from "@service/common/auth/service.ts";
import { createConfigService, configTables } from "@service/common/config/index.ts";
import { createCryptoService } from "@service/common/crypto/service.ts";
import type { RequestContext } from "@service/common/route/controller.ts";
import { adminRealm } from "@service/features/admin/realm.ts";
import { adminTables } from "@service/features/admin/tables.ts";
import { commitSearchSync, googleConfigKey, loadSearchSettings } from "@service/features/analytics/search-config.ts";
import { accountPurpose, metricInserts, shiftDay } from "@service/features/analytics/search-performance.ts";
import { searchTables } from "@service/features/analytics/search-tables.ts";
import { createCmsEntryService, createCmsModuleService, createCmsRedirectService, createCmsSeoService, createCmsSiteFileService, createCmsSiteService } from "@service/features/cms/service.ts";
import { cmsTables } from "@service/features/cms/tables.ts";
import { createServiceGateway } from "@sitenera/service/gateway.ts";
import { aiApi } from "../../admin/src/api/modules/ai.ts";
import { installEntityFixture } from "./cms-entity-fixture.ts";

test("Admin search decline traces keyword and URL evidence to CMS from unrelated pages", async (t) => {
  const database = createSqliteDatabase(":memory:", await loadSqliteConstructor());
  t.after(() => database.close());
  database.execute(renderSqlSchema([...configTables, ...searchTables, ...cmsTables, ...adminTables]));
  const entries = new Map<string, string>();
  const cache: Cache = {
    async get(key) { return entries.get(key) ?? null; },
    async getMany(keys) { return keys.map((key) => entries.get(key) ?? null); },
    async put(key, value) { entries.set(key, value); },
    async delete(key) { entries.delete(key); },
    async list() { return [...entries.keys()]; },
  };
  const config = createConfigService({ database, cache });
  const secrets = createCryptoService({ appKey: crypto.randomUUID() });
  const site = await createCmsSiteService(database).create({
    defaultLocale: "en", supportedLocales: ["en", "fr"], defaultCurrency: "usd",
    domains: [{ host: "example.com", canonicalPolicy: "independent" }],
  });
  const module = await createCmsModuleService(database).create(site.id, { key: "page", name: "Pages", type: "page", routePrefix: "" });
  await installEntityFixture(database, module.id, { key: module.key });
  const entry = await createCmsEntryService(database).create(module.id, { page: { routeKey: "/loss", templateKey: "page" } });
  assert.ok(entry.page);
  const pageId = entry.page.id;
  await createCmsSeoService(database).savePage(pageId, { noindex: true, includeInSitemap: false });
  const redirects = createCmsRedirectService(database);
  await redirects.create(site.id, { fromPath: "/legacy", toPath: "/generic", statusCode: 302 });
  await redirects.create(site.id, { host: "example.com", fromPath: "/legacy", toPath: "/loss", statusCode: 301 });
  await redirects.create(site.id, { fromPath: "/file.txt", toPath: "/loss" });
  await createCmsSiteFileService(database).create(site.id, { path: "/file.txt", contentType: "text/plain", content: { type: "text", text: "Fixture" } });
  const privateKey = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" });
  const settings = { property: "sc-domain:example.com", country: "usa", device: "MOBILE", scopeId: "scope-1", keywords: ["harbor"],
    encryptedAccount: await secrets.encrypt(JSON.stringify({ client_email: "fixture@example.com", private_key: privateKey }), accountPurpose) };
  await config.set(googleConfigKey, { value: settings });
  await config.set("ai.provider.default", { value: { apiKey: "fixture-model-key" } });
  const connection = await loadSearchSettings(config);
  assert.ok(connection);
  const endDay = "2026-11-20";
  const baselineEnd = "2026-11-13";
  const observations = [
    ...Array.from({ length: 14 }, (_, index) => ({ day: shiftDay(endDay, index - 13), keyword: "harbor",
      clicks: index < 7 ? 10 : 4, impressions: 20, position: 3 })),
    { day: baselineEnd, keyword: "pier", clicks: 8, impressions: 10, position: 4 },
    { day: endDay, keyword: "pier", clicks: 5, impressions: 10, position: 4 },
    { day: endDay, keyword: "only current", clicks: 5, impressions: 10, position: 4 },
  ];
  await commitSearchSync(database, config, connection, {
    syncedAt: "2026-11-22T10:00:00Z", throughDay: endDay, error: null,
  }, metricInserts(database, settings.scopeId, observations));

  database.execute("insert into admin_accounts (id, account, name, password_hash, status, created_at, updated_at) values ('operator', 'operator', 'Operator', 'unused', 'active', '2026-01-01', '2026-01-01')");
  const auth = createAuthService({ crypto: secrets, cache });
  const session = await openSession(auth, adminRealm, database, {
    accountId: "operator", token: "search-drop-refresh",
    client: { deviceId: "browser", clientType: "web", deviceName: null, userAgent: null, ipAddress: null },
  });
  const access = await issueAccess(auth, adminRealm, database, session.sessionId);
  assert.ok(access);
  const cookie = `sitenera_admin_access=${access.accessToken}`;
  let failCurrent = false;
  let failBaseline = false;
  let providerQueries = 0;
  const app = {
    platform: { mode: "development", appName: "sitenera", environment: {} }, configuration: { allowedOrigins: [] },
    crypto: async () => secrets, cache: async () => cache, config: async () => config,
    database: async () => database, auth: async () => auth, ai: async () => ai,
  };
  const summaryId = "get_admin_analytics_search-drop-summary";
  const pagesId = "get_admin_analytics_search-drop-pages";
  const diagnosticsId = "get_admin_cms-seo_landing-diagnostics";
  const ai = createAIService({ app, registry: appAI, getConfig: async () => config, providers: {
    create: () => ({
      async generateText(input) {
        assert.match(input.system, /even from unrelated pages/);
        const describe = input.tools.find(({ name }) => name === "admin_assistant_api_describe")!;
        const call = input.tools.find(({ name }) => name === "admin_assistant_api_call")!;
        const catalog = await describe.execute({}, {}) as { operations: { id: string; method: string }[] };
        assert.deepEqual(catalog.operations.filter(({ id }) => [summaryId, pagesId, diagnosticsId].includes(id)).map(({ id, method }) => [id, method]).sort(),
          [summaryId, pagesId, diagnosticsId].map((id) => [id, "GET"]).sort());
        const { data: summary } = await call.execute({ operationId: summaryId }, {}) as { data: {
          scope: { siteId: string; revision: number; timeZone: string };
          windows: { current: { from: string; to: string }; baseline: { from: string; to: string } };
          keywords: { keyword: string; current: { clicks: number }; baseline: { clicks: number }; delta: { clicks: number } }[];
        } };
        assert.equal(summary.scope.timeZone, "America/Los_Angeles");
        assert.deepEqual(summary.windows, { current: { from: "2026-11-14", to: endDay }, baseline: { from: "2026-11-07", to: baselineEnd } });
        assert.deepEqual(summary.keywords.map(({ keyword, current, baseline, delta }) => [keyword, current.clicks, baseline.clicks, delta.clicks]),
          [["harbor", 28, 70, -42]]);
        const { data: compared } = await call.execute({ operationId: pagesId, query: {
          siteId: summary.scope.siteId, keyword: summary.keywords[0]!.keyword, endDay: summary.windows.current.to, revision: summary.scope.revision,
        } }, {}) as { data: { pages: { url: string; delta: { clicks: number } | null }[] } };
        assert.equal(compared.pages[0]?.delta?.clicks, -30);
        const url = new URL(compared.pages[0]!.url);
        const { data: diagnostic } = await call.execute({ operationId: diagnosticsId, query: {
          siteId: summary.scope.siteId, host: url.hostname, path: url.pathname,
        } }, {}) as { data: { pageId: string; seo: { noindex: boolean } } };
        assert.equal(diagnostic.pageId, pageId);
        assert.deepEqual(diagnostic.seo, { noindex: true, includeInSitemap: false });
        return { text: `${summary.keywords[0]!.keyword}: ${summary.keywords[0]!.delta.clicks} clicks. ${url.pathname}: ${compared.pages[0]!.delta!.clicks} clicks. CMS noindex: ${diagnostic.seo.noindex}.`,
          model: "fixture", finishReason: "stop", usage: {} };
      },
    }),
  } });
  const runtime = await openServiceRuntime(defineServiceApplication({
    modules: appRouteModules, middleware: appMiddlewares, scopes: appScopeMiddlewares,
  }), app as unknown as RequestContext["app"]);
  const gateway = createServiceGateway(runtime);
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.pathname === "/_/admin/ai/assistant-chat") {
      const headers = new Headers(init?.headers);
      headers.set("cookie", cookie);
      return gateway(new Request(url, { ...init, headers }));
    }
    if (url.href === "https://oauth2.googleapis.com/token") return Response.json({ access_token: "fixture-search-token" });
    assert.equal(url.hostname, "www.googleapis.com");
    providerQueries++;
    const query = JSON.parse(String(init?.body));
    const isCurrent = query.endDate === endDay;
    assert.equal(query.startDate, isCurrent ? "2026-11-14" : "2026-11-07");
    assert.equal(query.endDate, isCurrent ? endDay : baselineEnd);
    assert.deepEqual(query.dimensions, ["page"]);
    assert.equal(query.dataState, "final");
    assert.equal(query.rowLimit, 21);
    assert.deepEqual(query.dimensionFilterGroups[0].filters, [
      { dimension: "query", operator: "equals", expression: "harbor" },
      { dimension: "country", operator: "equals", expression: "usa" },
      { dimension: "device", operator: "equals", expression: "MOBILE" },
    ]);
    if (isCurrent ? failCurrent : failBaseline) return new Response(null, { status: 503 });
    const row = (path: string, clicks: number, impressions = 100) => ({ keys: [`https://example.com${path}`], clicks, impressions, position: 2 });
    return Response.json({ rows: isCurrent ? [row("/loss", 10), row("/legacy", 2), row("/zero", 0, 0)] : [
      row("/loss", 40), row("/legacy", 7), row("/zero", 0, 0),
      ...Array.from({ length: 18 }, (_, index) => row(`/baseline-only/${index}`, 1)),
    ] });
  });

  for (const page of [{ pageId: "dashboard", feature: "dashboard", guideSlug: "dashboard" }, undefined]) {
    const events: unknown[] = [];
    await aiApi.streamAssistant({ messages: [{ role: "user", content: "Investigate the Google search decline." }], page,
      liveBrowserTools: true }, new AbortController().signal, (event) => events.push(event));
    assert.deepEqual(events.at(-1), { type: "done", output: "harbor: -42 clicks. /loss: -30 clicks. CMS noindex: true." });
  }
  const get = async (path: string, query: Record<string, string> = {}, authenticated = true) => {
    const url = new URL(`https://service.example/_/admin/${path}`);
    url.search = new URLSearchParams(query).toString();
    const response = await gateway(new Request(url, { headers: authenticated ? { cookie } : {} }));
    return { status: response.status, ...await response.json() };
  };
  const compare = { siteId: site.id, keyword: "harbor", endDay, revision: String(connection.revision) };
  const pages = () => get("analytics/search-drop-pages", compare);
  const diagnostic = (host: string, path: string) => get("cms-seo/landing-diagnostics", { siteId: site.id, host, path });
  const paired = await pages();
  assert.equal(paired.status, 200);
  assert.deepEqual(paired.data.coverage, { current: { status: "available", count: 3, truncated: false },
    baseline: { status: "available", count: 20, truncated: true } });
  const missing = paired.data.pages.find(({ url }: { url: string }) => url.endsWith("/baseline-only/0"));
  assert.equal(missing.current, null);
  assert.equal(missing.delta, null);
  const zero = paired.data.pages.find(({ url }: { url: string }) => url.endsWith("/zero"));
  assert.equal(zero.current.ctr, null);
  assert.equal(zero.delta.clickChangePercent, null);
  assert.deepEqual((await diagnostic("EXAMPLE.COM.", "/legacy")).data.redirect, { kind: "path", statusCode: 301, location: "/loss" });
  assert.equal((await diagnostic("example.com", "/file.txt")).data.status, "site_file");
  assert.equal((await diagnostic("other.example", "/loss")).data.status, "host_not_in_active_site");
  assert.equal((await diagnostic("example.com", "/fr/loss")).data.pageId, pageId);
  assert.equal((await diagnostic("example.com", "/missing")).data.status, "page_not_found");
  assert.equal((await get("analytics/search-drop-summary")).data.coverage.keywordsWithMissingDays, 1);
  assert.equal((await get("analytics/search-drop-summary", { siteId: "wrong-site" })).status, 404);
  assert.equal((await get("analytics/search-drop-summary", {}, false)).status, 401);
  failCurrent = true;
  const partial = await pages();
  assert.equal(partial.data.status, "partial");
  assert.deepEqual(partial.data.coverage.current, { status: "unavailable", count: null, truncated: null });
  assert.ok(partial.data.pages.every((item: { delta: null }) => item.delta === null));
  failBaseline = true;
  assert.equal((await pages()).error.code, "search_drop_provider_unavailable");

  const current = await loadSearchSettings(config);
  assert.ok(current);
  await commitSearchSync(database, config, current, { syncedAt: current.syncedAt, throughDay: endDay, error: "upstream failed" }, [
    database.prepare("delete from analytics_search_days where day <= ?").bind(baselineEnd),
  ]);
  const noBaseline = (await get("analytics/search-drop-summary")).data;
  assert.equal(noBaseline.status, "no_comparison");
  assert.equal(noBaseline.sync.failed, true);
  assert.deepEqual(noBaseline.keywords, []);
  await config.set(googleConfigKey, { value: { ...settings, country: "can" } });
  const previousQueries = providerQueries;
  assert.equal((await pages()).error.code, "search_drop_scope_changed");
  assert.equal(providerQueries, previousQueries);
  await config.set(googleConfigKey, { value: { ...settings, scopeId: "scope-2" } });
  assert.equal((await get("analytics/search-drop-summary")).data.status, "not_synced");
  await config.delete(googleConfigKey);
  assert.equal((await get("analytics/search-drop-summary")).data.status, "not_configured");
});
