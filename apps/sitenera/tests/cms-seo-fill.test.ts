import { aiOf, generated } from "./seo-ai-fixture.ts";
import { matchesQueryPrefix } from "./query-shape.ts";
import { testDouble } from "./test-double.ts";
import { installEntityFixture } from "./cms-entity-fixture.ts";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { createSqliteDatabase, loadSqliteConstructor } from "@platform/database/sqlite.ts";
import { configTables } from "@service/common/config/tables.ts";
import { documentGenerationKey } from "@platform/http/cache-control.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { Queue } from "@service/common/queue/model/contracts.ts";
import { backgroundIdentityKey } from "@service/common/queue/handler.ts";
import { handlers } from "@service/features/cms/background.ts";
import { cmsTables } from "@service/features/cms/tables.ts";
import { createCmsEntryService } from "@service/features/cms/entry/service.ts";
import { createCmsModuleService } from "@service/features/cms/module/service.ts";
import { seoLocaleFillSettings } from "@service/features/cms/seo/settings.ts";
import { generatePageSeoLocales } from "@service/features/cms/seo/generate.ts";
import { cmsSeoFillPageJob, cmsSeoSyncLocalesJob } from "@service/features/cms/seo/jobs.ts";
import { createCmsSeoService } from "@service/features/cms/seo/service.ts";
import { runSeoFillPage, runSeoLocaleReconcile, runSeoSyncLocales } from "@service/features/cms/seo/work.ts";
import { createCmsSiteService } from "@service/features/cms/site/service.ts";

describe("cms seo locale fill", () => {
  it("fills only missing copy and keeps an existing title, image, and noindex", async () => {
    const { database, close } = await openDatabase();
    const jobs: JobCall[] = [];
    const calls: string[] = [];
    try {
      const site = await createCmsSiteService(database).create({
        defaultLocale: "en",
        supportedLocales: ["en"],
        defaultCurrency: "usd",
      });
      const moduleId = await createModule(database, site.id);
      const kept = await createPage(database, moduleId, "/kept");
      const open = await createPage(database, moduleId, "/open");
      const sites = createCmsSiteService(database, undefined, undefined, () => queueOf(jobs));
      const added = await sites.update(site.id, { expectedRevision: site.revision, supportedLocales: ["en", "zh-cn"] });
      assert.ok(added);
      assert.equal(jobs.at(-1)?.key, cmsSeoSyncLocalesJob.key);
      const seo = createCmsSeoService(database);
      await seo.saveLocale(kept.pageId, {
        locale: "en", title: "Source title", description: "Source description", keywords: null, image: null, noindex: false,
      });
      await seo.saveLocale(kept.pageId, { locale: "zh-cn", title: "Kept", description: null, keywords: "Kept keyword", image: null, noindex: false });
      await seo.saveLocale(open.pageId, {
        locale: "zh-cn",
        title: null,
        description: null,
        keywords: null,
        image: { id: "image-1", reference: "asset.image" },
        noindex: true,
      });
      const late = await createPage(database, moduleId, "/late");
      await runSeoSyncLocales({ database, queue: queueOf(jobs) }, {});
      const fills = jobs.filter((job) => job.key === cmsSeoFillPageJob.key);
      assert.equal(fills.length, 2);
      const keptFill = fills.find((job) => job.payload.pageId === kept.pageId);
      const openFill = fills.find((job) => job.payload.pageId === open.pageId);
      assert.ok(keptFill?.payload.attemptId);
      assert.ok(openFill?.payload.attemptId);
      assert.equal(await runSeoFillPage(
        { database, ai: aiOf(true, calls, (prompt) => generated(prompt)) },
        { pageId: kept.pageId, attemptId: keptFill.payload.attemptId },
      ), true);
      const keptCopy = await database.prepare(
        "select title, description, keywords from cms_seo_locales where page_id = ? and locale = ?",
      ).bind(kept.pageId, "zh-cn").first<{ title: string; description: string; keywords: string }>();
      assert.equal(keptCopy?.title, "Kept");
      assert.equal(keptCopy?.description, "hello world");
      assert.equal(keptCopy?.keywords, "Kept keyword");
      await database.prepare(
        "insert into cms_page_locales (page_id, locale, content_json, revision) values (?, ?, ?, 1)",
      ).bind(open.pageId, "zh-cn", "{\"slots\":{\"kept\":true}}").run();
      const bodyBefore = await database.prepare("select content_json from cms_pages where id = ?").bind(open.pageId).first<{ content_json: string }>();
      const wrote = await runSeoFillPage(
        { database, ai: aiOf(true, calls, (prompt) => generated(prompt)) },
        { pageId: open.pageId, attemptId: openFill.payload.attemptId },
      );
      assert.equal(wrote, true);
      assert.equal((await database.prepare("select content_json from cms_pages where id = ?").bind(open.pageId).first<{ content_json: string }>())?.content_json, bodyBefore?.content_json);
      assert.equal((await database.prepare("select content_json from cms_page_locales where page_id = ? and locale = ?").bind(open.pageId, "zh-cn").first<{ content_json: string }>())?.content_json, "{\"slots\":{\"kept\":true}}");
      assert.deepEqual(JSON.parse(calls[0]!).locales, ["zh-cn"]);
      assert.deepEqual(JSON.parse(calls[0]!).page.sourceSeo, {
        title: "Source title",
        description: "Source description",
      });
      assert.equal(await titleOf(database, kept.pageId, "zh-cn"), "Kept");
      const filled = await database.prepare(
        "select title, description, keywords, image_json, noindex from cms_seo_locales where page_id = ? and locale = ?",
      ).bind(open.pageId, "zh-cn").first<{ title: string; description: string; keywords: string; image_json: string; noindex: number }>();
      assert.equal(filled?.title, "Title zh-cn");
      assert.equal(filled?.description, "hello world");
      assert.equal(filled?.keywords, "a, b");
      assert.equal(filled?.noindex, 1);
      assert.equal(JSON.parse(filled?.image_json ?? "{}").id, "image-1");
      assert.equal(await database.prepare("select page_id from cms_seo_locale_work where page_id = ?").bind(late.pageId).first(), null);
      assert.equal((await database.prepare("select count(*) as count from cms_seo_locale_work").first<{ count: number }>())?.count, 0);
      const before = await titleOf(database, kept.pageId, "zh-cn");
      await generatePageSeoLocales(database, aiOf(true, calls, (prompt) => generated(prompt)), { pageId: kept.pageId, locales: ["zh-cn"] });
      assert.equal(await titleOf(database, kept.pageId, "zh-cn"), before);
      assert.ok(JSON.parse(calls.at(-1)!).duplicateFields.length);
    } finally {
      await close();
    }
  });

  it("rolls back the language change if SEO work registration fails", async () => {
    const { database, close } = await openDatabase();
    const jobs: JobCall[] = [];
    try {
      const sites = createCmsSiteService(database, undefined, undefined, () => queueOf(jobs));
      const site = await sites.create({ defaultLocale: "en", supportedLocales: ["en"], defaultCurrency: "usd" });
      const page = await createPage(database, await createModule(database, site.id), "/open");
      const patch = { expectedRevision: site.revision, supportedLocales: ["en", "fr"] };
      await database.prepare(
        "create trigger reject_seo_work before insert on cms_seo_locale_work begin select raise(abort, 'SEO work registration failed'); end",
      ).run();

      await assert.rejects(sites.update(site.id, patch), /SEO work registration failed/);
      assert.deepEqual((await sites.get())?.supportedLocales, ["en"]);
      assert.equal((await sites.get())?.revision, site.revision);
      assert.equal(jobs.length, 0);

      await database.prepare("drop trigger reject_seo_work").run();
      assert.deepEqual((await sites.update(site.id, patch))?.supportedLocales, ["en", "fr"]);
      assert.equal((await workOf(database, page.pageId, "fr"))?.state, "queued");
      assert.equal(jobs.at(-1)?.key, cmsSeoSyncLocalesJob.key);
    } finally {
      await close();
    }
  });

  it("keeps the rendered page when background SEO fill rewrites the locale cache", async () => {
    const { database, close } = await openDatabase();
    const jobs: JobCall[] = [];
    const calls: string[] = [];
    const stored = new Map<string, string>([["page-document:blog.example/open", "rendered"]]);
    try {
      const site = await createCmsSiteService(database).create({
        defaultLocale: "en",
        supportedLocales: ["en"],
        defaultCurrency: "usd",
        domains: [{ host: "blog.example", canonicalPolicy: "independent" }],
      });
      const page = await createPage(database, await createModule(database, site.id), "/open");
      const added = await createCmsSiteService(database, undefined, undefined, () => queueOf(jobs)).update(site.id, {
        expectedRevision: site.revision,
        supportedLocales: ["en", "zh-cn"],
      });
      assert.ok(added);
      await runSeoSyncLocales({ database, queue: queueOf(jobs) }, {});
      const fill = jobs.find((job) => job.key === cmsSeoFillPageJob.key && job.payload.pageId === page.pageId);
      assert.ok(fill?.payload.attemptId);
      const handler = handlers.get(backgroundIdentityKey({ kind: "job", key: cmsSeoFillPageJob.key }));
      assert.ok(handler);
      const cache = memoryCache(stored);
      const run = await handler.create({
        get(key) {
          if (key === "database") return database;
          if (key === "cache") return cache;
          if (key === "ai") return aiOf(true, calls, (prompt) => generated(prompt));
          if (key === "translation") return { async readSource() { return undefined; } };
          if (key === "queue") return queueOf(jobs);
          throw new Error(`Unexpected capability: ${key}`);
        },
      });
      await run({ pageId: page.pageId, attemptId: fill.payload.attemptId }, {
        executionId: crypto.randomUUID(), jobId: crypto.randomUUID(), requestId: crypto.randomUUID(),
        queueKey: "default", triggeredAt: new Date().toISOString(), attempt: 1, signal: new AbortController().signal,
      });
      assert.equal(await titleOf(database, page.pageId, "zh-cn"), "Title zh-cn");
      assert.equal(stored.get("page-document:blog.example/open"), "rendered");
      assert.match(stored.get(`seo-locale:${page.pageId}:zh-cn`) ?? "", /Title zh-cn/);
    } finally {
      await close();
    }
  });

  it("reports the written locale when clearing its work row fails", async () => {
    const { database, close } = await openDatabase();
    const jobs: JobCall[] = [];
    const calls: string[] = [];
    try {
      const site = await createCmsSiteService(database).create({ defaultLocale: "en", supportedLocales: ["en"], defaultCurrency: "usd" });
      const page = await createPage(database, await createModule(database, site.id), "/open");
      await createCmsSiteService(database, undefined, undefined, () => queueOf(jobs)).update(site.id, {
        expectedRevision: site.revision,
        supportedLocales: ["en", "zh-cn"],
      });
      await runSeoSyncLocales({ database, queue: queueOf(jobs) }, {});
      const fill = jobs.find((job) => job.key === cmsSeoFillPageJob.key && job.payload.pageId === page.pageId);
      assert.ok(fill?.payload.attemptId);
      const wrote = await runSeoFillPage(
        { database: failOnceOnWorkDelete(database), ai: aiOf(true, calls, (prompt) => generated(prompt)) },
        { pageId: page.pageId, attemptId: fill.payload.attemptId },
      );
      assert.equal(wrote, true);
      assert.equal(await titleOf(database, page.pageId, "zh-cn"), "Title zh-cn");
    } finally {
      await close();
    }
  });

  it("rewrites the page SEO cache before dropping filled work", async () => {
    const { database, close } = await openDatabase();
    const jobs: JobCall[] = [];
    const calls: string[] = [];
    try {
      const site = await createCmsSiteService(database).create({ defaultLocale: "en", supportedLocales: ["en"], defaultCurrency: "usd" });
      const page = await createPage(database, await createModule(database, site.id), "/open");
      await createCmsSiteService(database, undefined, undefined, () => queueOf(jobs)).update(site.id, {
        expectedRevision: site.revision,
        supportedLocales: ["en", "zh-cn"],
      });
      await runSeoSyncLocales({ database, queue: queueOf(jobs) }, {});
      const fill = jobs.find((job) => job.key === cmsSeoFillPageJob.key && job.payload.pageId === page.pageId);
      assert.ok(fill?.payload.attemptId);
      const wrote = await runSeoFillPage(
        { database, cache: failOnceCache(), ai: aiOf(true, calls, (prompt) => generated(prompt)) },
        { pageId: page.pageId, attemptId: fill.payload.attemptId },
      );
      assert.equal(wrote, true);
      assert.equal(await titleOf(database, page.pageId, "zh-cn"), "Title zh-cn");
      assert.equal((await workOf(database, page.pageId, "zh-cn"))?.state, "retry_wait");
      await runSeoSyncLocales({ database, queue: queueOf(jobs) }, {});
      assert.equal((await workOf(database, page.pageId, "zh-cn"))?.state, "retry_wait");
      const stored = new Map<string, string>([[`seo-locale:${page.pageId}:zh-cn`, "null"]]);
      await runSeoLocaleReconcile({ database, cache: memoryCache(stored), queue: queueOf(jobs), ai: aiOf(false, calls) });
      assert.equal(calls.length, 1);
      assert.ok(stored.get(documentGenerationKey));
      assert.match(stored.get(`seo-locale:${page.pageId}:zh-cn`) ?? "", /Title zh-cn/);
      assert.equal(await workOf(database, page.pageId, "zh-cn"), null);
    } finally {
      await close();
    }
  });

  it("leaves the site saved when AI is off and the reconcile fills once AI is ready", async () => {
    const { database, close } = await openDatabase();
    const jobs: JobCall[] = [];
    const calls: string[] = [];
    try {
      const site = await createCmsSiteService(database).create({ defaultLocale: "en", supportedLocales: ["en"], defaultCurrency: "usd" });
      const page = await createPage(database, await createModule(database, site.id), "/open");
      const saved = await createCmsSiteService(database, undefined, undefined, () => queueOf(jobs)).update(site.id, {
        expectedRevision: site.revision,
        supportedLocales: ["en", "zh-cn"],
      });
      assert.equal(saved?.supportedLocales.includes("zh-cn"), true);
      await runSeoSyncLocales({ database, queue: queueOf(jobs) }, {});
      const fill = jobs.find((job) => job.key === cmsSeoFillPageJob.key);
      assert.ok(fill?.payload.pageId && fill.payload.attemptId);
      assert.equal(await runSeoFillPage({ database, ai: aiOf(false, calls) }, { pageId: fill.payload.pageId, attemptId: fill.payload.attemptId }), false);
      assert.equal(calls.length, 0);
      assert.equal(await titleOf(database, page.pageId, "zh-cn"), undefined);
      const waiting = await workOf(database, page.pageId, "zh-cn");
      assert.equal(waiting?.state, "queued");
      assert.equal(waiting?.attempt_count, 1);
      const queued = jobs.length;
      await runSeoLocaleReconcile({ database, queue: queueOf(jobs), ai: aiOf(false, calls) });
      assert.equal(jobs.length, queued);
      await runSeoLocaleReconcile({ database, queue: queueOf(jobs), ai: aiOf(true, calls, (prompt) => generated(prompt)) });
      const retry = jobs.at(-1);
      assert.equal(retry?.key, cmsSeoFillPageJob.key);
      assert.equal(await runSeoFillPage(
        { database, ai: aiOf(true, calls, (prompt) => generated(prompt)) },
        { pageId: retry?.payload.pageId ?? "", attemptId: retry?.payload.attemptId ?? "" },
      ), true);
      assert.equal(await titleOf(database, page.pageId, "zh-cn"), "Title zh-cn");
    } finally {
      await close();
    }
  });

  it("retries incomplete SEO copy with backoff and stops after repeated failures", async () => {
    const { database, close } = await openDatabase();
    const jobs: JobCall[] = [];
    const calls: string[] = [];
    try {
      const site = await createCmsSiteService(database).create({ defaultLocale: "en", supportedLocales: ["en"], defaultCurrency: "usd" });
      const page = await createPage(database, await createModule(database, site.id), "/open");
      await createCmsSiteService(database, undefined, undefined, () => queueOf(jobs)).update(site.id, {
        expectedRevision: site.revision,
        supportedLocales: ["en", "zh-cn"],
      });
      const started = await workOf(database, page.pageId, "zh-cn");
      assert.ok(started);
      const now = started.next_attempt_at;
      await runSeoSyncLocales({ database, queue: queueOf(jobs) }, {}, now);
      const first = jobs.find((job) => job.key === cmsSeoFillPageJob.key);
      assert.ok(first?.payload.attemptId);
      const incomplete = aiOf(true, calls, () => ({
        locales: [{ locale: "zh-cn", title: "Title without description", description: "", keywords: "" }],
      }));
      assert.equal(await runSeoFillPage(
        { database, ai: incomplete },
        { pageId: page.pageId, attemptId: first.payload.attemptId },
        now,
      ), false);
      assert.equal(await titleOf(database, page.pageId, "zh-cn"), undefined);
      assert.equal(calls.length, 1);
      const waiting = await workOf(database, page.pageId, "zh-cn");
      assert.equal(waiting?.state, "retry_wait");
      assert.equal(waiting?.attempt_count, 1);
      assert.equal(waiting?.next_attempt_at, new Date(Date.parse(now) + 5 * 60_000).toISOString());
      const before = jobs.length;
      await runSeoLocaleReconcile({ database, queue: queueOf(jobs), ai: aiOf(true, calls) }, new Date(Date.parse(waiting?.next_attempt_at ?? now) - 1000).toISOString());
      assert.equal(jobs.length, before);
      await runSeoLocaleReconcile({ database, queue: queueOf(jobs), ai: aiOf(true, calls) }, waiting?.next_attempt_at ?? now);
      const second = jobs.at(-1);
      assert.equal(second?.key, cmsSeoFillPageJob.key);
      const secondAt = waiting?.next_attempt_at ?? now;
      await runSeoFillPage({ database, ai: aiOf(true, calls) }, { pageId: page.pageId, attemptId: second?.payload.attemptId ?? "" }, secondAt);
      const again = await workOf(database, page.pageId, "zh-cn");
      assert.equal(again?.attempt_count, 2);
      assert.equal(again?.next_attempt_at, new Date(Date.parse(secondAt) + 15 * 60_000).toISOString());
      await runSeoLocaleReconcile({ database, queue: queueOf(jobs), ai: aiOf(true, calls) }, again?.next_attempt_at ?? now);
      const third = jobs.at(-1);
      const thirdAt = again?.next_attempt_at ?? now;
      await runSeoFillPage({ database, ai: aiOf(true, calls) }, { pageId: page.pageId, attemptId: third?.payload.attemptId ?? "" }, thirdAt);
      const delayed = await workOf(database, page.pageId, "zh-cn");
      assert.equal(delayed?.state, "retry_wait");
      assert.equal(delayed?.attempt_count, 3);
      assert.equal(delayed?.next_attempt_at, new Date(Date.parse(thirdAt) + 60 * 60_000).toISOString());
      await runSeoLocaleReconcile({ database, queue: queueOf(jobs), ai: aiOf(true, calls) }, delayed?.next_attempt_at ?? now);
      const fourth = jobs.at(-1);
      await runSeoFillPage({ database, ai: aiOf(true, calls) }, { pageId: page.pageId, attemptId: fourth?.payload.attemptId ?? "" }, delayed?.next_attempt_at ?? now);
      const failed = await workOf(database, page.pageId, "zh-cn");
      assert.equal(failed?.state, "failed");
      assert.equal(failed?.attempt_count, 4);
      const stopped = jobs.length;
      await runSeoLocaleReconcile({ database, queue: queueOf(jobs), ai: aiOf(true, calls) }, new Date(Date.parse(failed?.updated_at ?? now) + 86_400_000).toISOString());
      assert.equal(jobs.length, stopped);
      assert.equal(calls.length, 4);
      assert.equal(await titleOf(database, page.pageId, "zh-cn"), undefined);
    } finally {
      await close();
    }
  });

  it("keeps removed copy for seven days and deletes it after the retention", async () => {
    const { database, close } = await openDatabase();
    const jobs: JobCall[] = [];
    const calls: string[] = [];
    try {
      const site = await createCmsSiteService(database).create({ defaultLocale: "en", supportedLocales: ["en"], defaultCurrency: "usd" });
      const moduleId = await createModule(database, site.id);
      const page = await createPage(database, moduleId, "/open");
      const sites = createCmsSiteService(database, undefined, undefined, () => queueOf(jobs));
      const added = await sites.update(site.id, { expectedRevision: site.revision, supportedLocales: ["en", "zh-cn"] });
      assert.ok(added);
      await runSeoSyncLocales({ database, queue: queueOf(jobs) }, {});
      const fill = jobs.find((job) => job.key === cmsSeoFillPageJob.key);
      await runSeoFillPage(
        { database, ai: aiOf(true, calls, (prompt) => generated(prompt)) },
        { pageId: page.pageId, attemptId: fill?.payload.attemptId ?? "" },
      );
      const removed = await sites.update(added.id, { expectedRevision: added.revision, supportedLocales: ["en"] });
      assert.ok(removed);
      assert.equal(await titleOf(database, page.pageId, "zh-cn"), "Title zh-cn");
      await database.prepare(
        "insert into cms_page_locales (page_id, locale, content_json, revision) values (?, ?, ?, 1)",
      ).bind(page.pageId, "zh-cn", "{\"slots\":{}}").run();
      assert.ok(await database.prepare("select locale from cms_seo_locale_removals where locale = ?").bind("zh-cn").first());
      const marked = await database.prepare("select removed_at from cms_seo_locale_removals where locale = ?").bind("zh-cn").first<{ removed_at: string }>();
      assert.equal(await runSeoLocaleReconcile({
        database,
        queue: queueOf(jobs),
        ai: aiOf(true, calls),
      }, new Date(Date.parse(marked?.removed_at ?? "") + 6 * 86_400_000).toISOString()), false);
      assert.equal(await titleOf(database, page.pageId, "zh-cn"), "Title zh-cn");
      assert.equal(await pageLocaleOf(database, page.pageId, "zh-cn"), "zh-cn");
      const fresh = await createPage(database, moduleId, "/fresh");
      const restored = await sites.update(removed.id, { expectedRevision: removed.revision, supportedLocales: ["en", "zh-cn"] });
      assert.ok(restored);
      assert.equal(await database.prepare("select locale from cms_seo_locale_removals where locale = ?").bind("zh-cn").first(), null);
      assert.equal(await titleOf(database, page.pageId, "zh-cn"), "Title zh-cn");
      assert.equal(await pageLocaleOf(database, page.pageId, "zh-cn"), "zh-cn");
      assert.equal(await workOf(database, page.pageId, "zh-cn"), null);
      assert.equal((await workOf(database, fresh.pageId, "zh-cn"))?.state, "queued");
      const callsBefore = calls.length;
      await runSeoSyncLocales({ database, queue: queueOf(jobs) }, {});
      assert.equal(calls.length, callsBefore);
      const dropped = await sites.update(restored.id, { expectedRevision: restored.revision, supportedLocales: ["en"] });
      assert.ok(dropped);
      const attemptId = "00000000-0000-4000-8000-000000000001";
      const lease = new Date(Date.parse(marked?.removed_at ?? "") + 8 * 86_400_000).toISOString();
      await database.prepare("update cms_seo_locale_removals set removed_at = ? where locale = ?").bind(
        new Date(Date.parse(lease) - 8 * 86_400_000).toISOString(),
        "zh-cn",
      ).run();
      await database.prepare(
        "insert into cms_seo_locale_work (page_id, locale, attempt_id, state, attempt_count, next_attempt_at, lease_until, last_error, updated_at) values (?, ?, ?, 'running', 1, ?, ?, null, ?)",
      ).bind(page.pageId, "zh-cn", attemptId, lease, lease, lease).run();
      assert.equal(await runSeoLocaleReconcile({ database, queue: queueOf(jobs), ai: aiOf(true, calls) }, new Date(Date.parse(lease) - 1000).toISOString()), false);
      assert.equal(await titleOf(database, page.pageId, "zh-cn"), "Title zh-cn");
      assert.equal(await pageLocaleOf(database, page.pageId, "zh-cn"), "zh-cn");
      assert.equal(await runSeoLocaleReconcile({ database, queue: queueOf(jobs), ai: aiOf(true, calls) }, new Date(Date.parse(lease) + 1000).toISOString()), true);
      assert.equal(await titleOf(database, page.pageId, "zh-cn"), undefined);
      assert.equal(await pageLocaleOf(database, page.pageId, "zh-cn"), undefined);
      assert.equal(await database.prepare("select locale from cms_seo_locale_removals where locale = ?").bind("zh-cn").first(), null);
    } finally {
      await close();
    }
  });

  it("keeps a page locale when fill work starts during a due purge", async () => {
    const { database, close } = await openDatabase();
    const jobs: JobCall[] = [];
    const calls: string[] = [];
    try {
      const site = await createCmsSiteService(database).create({ defaultLocale: "en", supportedLocales: ["en"], defaultCurrency: "usd" });
      const page = await createPage(database, await createModule(database, site.id), "/open");
      const sites = createCmsSiteService(database, undefined, undefined, () => queueOf(jobs));
      const added = await sites.update(site.id, { expectedRevision: site.revision, supportedLocales: ["en", "zh-cn"] });
      assert.ok(added);
      await runSeoSyncLocales({ database, queue: queueOf(jobs) }, {});
      const fill = jobs.find((job) => job.key === cmsSeoFillPageJob.key);
      await runSeoFillPage(
        { database, ai: aiOf(true, calls, (prompt) => generated(prompt)) },
        { pageId: page.pageId, attemptId: fill?.payload.attemptId ?? "" },
      );
      const removed = await sites.update(added.id, { expectedRevision: added.revision, supportedLocales: ["en"] });
      assert.ok(removed);
      await database.prepare(
        "insert into cms_page_locales (page_id, locale, content_json, revision) values (?, ?, ?, 1)",
      ).bind(page.pageId, "zh-cn", "{\"slots\":{}}").run();
      await database.prepare("update cms_seo_locale_removals set removed_at = ? where locale = ?").bind("2026-10-01T00:00:00.000Z", "zh-cn").run();
      const now = "2026-11-05T00:00:00.000Z";
      const lease = "2026-11-05T00:10:00.000Z";
      const purged = await runSeoLocaleReconcile({
        database: startWorkOnRunningCheck(database, () => database.prepare(
          "insert into cms_seo_locale_work (page_id, locale, attempt_id, state, attempt_count, next_attempt_at, lease_until, last_error, updated_at) values (?, ?, ?, 'running', 1, ?, ?, null, ?)",
        ).bind(page.pageId, "zh-cn", "00000000-0000-4000-8000-000000000002", now, lease, now).run()),
        queue: queueOf(jobs),
        ai: aiOf(true, calls),
      }, now);
      assert.equal(purged, false);
      assert.equal(await titleOf(database, page.pageId, "zh-cn"), "Title zh-cn");
      assert.equal(await pageLocaleOf(database, page.pageId, "zh-cn"), "zh-cn");
    } finally {
      await close();
    }
  });

  it("keeps restored copy when the language returns while a due removal is being purged", async () => {
    const { database, close } = await openDatabase();
    const jobs: JobCall[] = [];
    const calls: string[] = [];
    try {
      const site = await createCmsSiteService(database).create({ defaultLocale: "en", supportedLocales: ["en"], defaultCurrency: "usd" });
      const moduleId = await createModule(database, site.id);
      const page = await createPage(database, moduleId, "/open");
      const sites = createCmsSiteService(database, undefined, undefined, () => queueOf(jobs));
      const added = await sites.update(site.id, { expectedRevision: site.revision, supportedLocales: ["en", "zh-cn"] });
      assert.ok(added);
      await runSeoSyncLocales({ database, queue: queueOf(jobs) }, {});
      const fill = jobs.find((job) => job.key === cmsSeoFillPageJob.key);
      await runSeoFillPage(
        { database, ai: aiOf(true, calls, (prompt) => generated(prompt)) },
        { pageId: page.pageId, attemptId: fill?.payload.attemptId ?? "" },
      );
      const removed = await sites.update(added.id, { expectedRevision: added.revision, supportedLocales: ["en"] });
      assert.ok(removed);
      const fresh = await createPage(database, moduleId, "/fresh");
      await database.prepare("update cms_seo_locale_removals set removed_at = ? where locale = ?").bind("2026-10-01T00:00:00.000Z", "zh-cn").run();
      const purged = await runSeoLocaleReconcile({
        database: readdOnRunningCheck(database, () => sites.update(removed.id, {
          expectedRevision: removed.revision,
          supportedLocales: ["en", "zh-cn"],
        })),
        queue: queueOf(jobs),
        ai: aiOf(true, calls),
      }, "2026-11-05T00:00:00.000Z");
      assert.equal(purged, false);
      assert.equal(await titleOf(database, page.pageId, "zh-cn"), "Title zh-cn");
      assert.equal(await database.prepare("select locale from cms_seo_locale_removals where locale = ?").bind("zh-cn").first(), null);
      assert.equal((await workOf(database, fresh.pageId, "zh-cn"))?.state, "queued");
    } finally {
      await close();
    }
  });

  it("does not save copy when the language is removed while the model is running", async () => {
    const { database, close } = await openDatabase();
    const jobs: JobCall[] = [];
    const calls: string[] = [];
    try {
      const site = await createCmsSiteService(database).create({ defaultLocale: "en", supportedLocales: ["en"], defaultCurrency: "usd" });
      const page = await createPage(database, await createModule(database, site.id), "/open");
      const sites = createCmsSiteService(database, undefined, undefined, () => queueOf(jobs));
      const added = await sites.update(site.id, { expectedRevision: site.revision, supportedLocales: ["en", "zh-cn"] });
      assert.ok(added);
      await runSeoSyncLocales({ database, queue: queueOf(jobs) }, {});
      const fill = jobs.find((job) => job.key === cmsSeoFillPageJob.key);
      assert.ok(fill?.payload.pageId && fill.payload.attemptId);
      const wrote = await runSeoFillPage({
        database,
        ai: aiOf(true, calls, async (prompt) => {
          await sites.update(added.id, { expectedRevision: added.revision, supportedLocales: ["en"] });
          return generated(prompt);
        }),
      }, { pageId: fill.payload.pageId, attemptId: fill.payload.attemptId });
      assert.equal(wrote, false);
      assert.equal(calls.length, 1);
      assert.equal(await titleOf(database, page.pageId, "zh-cn"), undefined);
      assert.equal(await workOf(database, page.pageId, "zh-cn"), null);
    } finally {
      await close();
    }
  });

  it("replaces an in-flight SEO attempt when a removed language is added back", async () => {
    const { database, close } = await openDatabase();
    const jobs: JobCall[] = [];
    try {
      const sites = createCmsSiteService(database, undefined, undefined, () => queueOf(jobs));
      const site = await sites.create({ defaultLocale: "en", supportedLocales: ["en"], defaultCurrency: "usd" });
      const page = await createPage(database, await createModule(database, site.id), "/open");
      const added = await sites.update(site.id, { expectedRevision: site.revision, supportedLocales: ["en", "zh-cn"] });
      assert.ok(added);
      await runSeoSyncLocales({ database, queue: queueOf(jobs) }, {});
      const firstAttempt = jobs.find(job => job.key === cmsSeoFillPageJob.key)?.payload.attemptId;
      assert.ok(firstAttempt);

      const wrote = await runSeoFillPage({
        database,
        ai: aiOf(true, [], async prompt => {
          const removed = await sites.update(site.id, { expectedRevision: added.revision, supportedLocales: ["en"] });
          assert.ok(removed);
          await sites.update(site.id, { expectedRevision: removed.revision, supportedLocales: ["en", "zh-cn"] });
          return generated(prompt);
        }),
      }, { pageId: page.pageId, attemptId: firstAttempt });
      assert.equal(wrote, false);
      assert.equal(await titleOf(database, page.pageId, "zh-cn"), undefined);
      await runSeoSyncLocales({ database, queue: queueOf(jobs) }, {});
      const replacement = jobs.filter(job => job.key === cmsSeoFillPageJob.key).at(-1)?.payload.attemptId;
      assert.ok(replacement && replacement !== firstAttempt);
      assert.equal(await runSeoFillPage(
        { database, ai: aiOf(true, [], generated) },
        { pageId: page.pageId, attemptId: replacement },
      ), true);
    } finally {
      await close();
    }
  });

  it("dispatches only the in-flight page limit and leaves the rest due", async () => {
    const { database, close } = await openDatabase();
    const jobs: JobCall[] = [];
    try {
      const site = await createCmsSiteService(database).create({ defaultLocale: "en", supportedLocales: ["en"], defaultCurrency: "usd" });
      const moduleId = await createModule(database, site.id);
      const now = new Date().toISOString();
      const claimUntil = new Date(Date.parse(now) + seoLocaleFillSettings().claimWindowMs).toISOString();
      const limit = seoLocaleFillSettings().inFlightLimit;
      const ids = Array.from({ length: limit + 1 }, (_, index) => pageId(index + 1));
      for (const id of ids) {
        await database.prepare(
          "insert into cms_pages (id, module_id, route_prefix, route_key, route_path, template_key, content_json, status, created_at, updated_at) values (?, ?, '', ?, ?, 'page', '{}', 'active', ?, ?)",
        ).bind(id, moduleId, `/${id}`, `/${id}`, now, now).run();
        await database.prepare(
          "insert into cms_seo_locale_work (page_id, locale, attempt_id, state, attempt_count, next_attempt_at, lease_until, last_error, updated_at) values (?, 'zh-cn', ?, 'queued', 1, ?, null, null, ?)",
        ).bind(id, id, now, now).run();
      }
      await runSeoSyncLocales({ database, queue: queueOf(jobs) }, {}, now);
      assert.equal(jobs.filter((job) => job.key === cmsSeoFillPageJob.key).length, limit);
      assert.equal(jobs.some((job) => job.key === cmsSeoSyncLocalesJob.key), false);
      assert.equal((await workOf(database, pageId(1), "zh-cn"))?.next_attempt_at, claimUntil);
      assert.equal((await workOf(database, pageId(limit + 1), "zh-cn"))?.next_attempt_at, now);
      const first = jobs.find((job) => job.payload.pageId === pageId(1));
      assert.ok(first?.payload.attemptId);
      const calls: string[] = [];
      await runSeoFillPage({
        database,
        queue: queueOf(jobs),
        ai: aiOf(true, calls),
      }, { pageId: pageId(1), attemptId: first.payload.attemptId }, now);
      assert.equal(jobs.filter((job) => job.key === cmsSeoFillPageJob.key).length, limit + 1);
      const pumped = await workOf(database, pageId(limit + 1), "zh-cn");
      assert.ok(pumped);
      assert.ok(Date.parse(pumped.next_attempt_at) >= Date.parse(claimUntil));
      assert.ok(Date.parse(pumped.next_attempt_at) <= Date.now() + seoLocaleFillSettings().claimWindowMs + 5_000);
    } finally {
      await close();
    }
  });

  it("dispatches again after a page lease expires", async () => {
    const { database, close } = await openDatabase();
    const jobs: JobCall[] = [];
    const calls: string[] = [];
    try {
      const site = await createCmsSiteService(database).create({ defaultLocale: "en", supportedLocales: ["en"], defaultCurrency: "usd" });
      const moduleId = await createModule(database, site.id);
      const now = "2026-11-05T00:00:00.000Z";
      const expired = "2026-11-04T00:00:00.000Z";
      const limit = seoLocaleFillSettings().inFlightLimit;
      for (let index = 1; index <= limit; index += 1) {
        const id = pageId(index);
        await database.prepare(
          "insert into cms_pages (id, module_id, route_prefix, route_key, route_path, template_key, content_json, status, created_at, updated_at) values (?, ?, '', ?, ?, 'page', '{}', 'active', ?, ?)",
        ).bind(id, moduleId, `/${id}`, `/${id}`, now, now).run();
        await database.prepare(
          "insert into cms_seo_locale_work (page_id, locale, attempt_id, state, attempt_count, next_attempt_at, lease_until, last_error, updated_at) values (?, 'zh-cn', ?, 'running', 1, ?, ?, null, ?)",
        ).bind(id, id, expired, expired, now).run();
      }
      await runSeoLocaleReconcile({ database, queue: queueOf(jobs), ai: aiOf(true, calls) }, now);
      assert.equal(jobs.filter((job) => job.key === cmsSeoFillPageJob.key).length, limit);
    } finally {
      await close();
    }
  });

  it("fills a page registered after the fill started", async () => {
    const { database, close } = await openDatabase();
    const jobs: JobCall[] = [];
    const calls: string[] = [];
    try {
      const site = await createCmsSiteService(database).create({ defaultLocale: "en", supportedLocales: ["en"], defaultCurrency: "usd" });
      const moduleId = await createModule(database, site.id);
      const started = new Date(Date.now() - 5_000).toISOString();
      const recordedAt = new Date(Date.parse(started) + 1_000).toISOString();
      for (const page of [{ index: 1, at: started }, { index: 2, at: recordedAt }]) {
        const id = pageId(page.index);
        await database.prepare(
          "insert into cms_pages (id, module_id, route_prefix, route_key, route_path, template_key, content_json, status, created_at, updated_at) values (?, ?, '', ?, ?, 'page', '{}', 'active', ?, ?)",
        ).bind(id, moduleId, `/${id}`, `/${id}`, page.at, page.at).run();
        await database.prepare(
          "insert into cms_seo_locale_work (page_id, locale, attempt_id, state, attempt_count, next_attempt_at, lease_until, last_error, updated_at) values (?, 'zh-cn', ?, 'queued', 1, ?, null, null, ?)",
        ).bind(id, id, page.at, page.at).run();
      }
      await runSeoFillPage({
        database,
        queue: queueOf(jobs),
        ai: aiOf(true, calls, (prompt) => generated(prompt)),
      }, { pageId: pageId(1), attemptId: pageId(1) }, started);
      assert.equal(jobs.filter((job) => job.key === cmsSeoFillPageJob.key && job.payload.pageId === pageId(2)).length, 1);
    } finally {
      await close();
    }
  });

  it("keeps the site save when the queue rejects the sync", async () => {
    const { database, close } = await openDatabase();
    try {
      const site = await createCmsSiteService(database).create({ defaultLocale: "en", supportedLocales: ["en"], defaultCurrency: "usd" });
      const page = await createPage(database, await createModule(database, site.id), "/open");
      const saved = await createCmsSiteService(database, undefined, undefined, () => queueOf([], true)).update(site.id, {
        expectedRevision: site.revision,
        supportedLocales: ["en", "zh-cn"],
      });
      assert.equal(saved?.supportedLocales.includes("zh-cn"), true);
      const work = await workOf(database, page.pageId, "zh-cn");
      assert.equal(work?.state, "queued");
      assert.ok(work && work.next_attempt_at <= new Date().toISOString());
    } finally {
      await close();
    }
  });

  it("keeps the removal until the deleted locale cache is rewritten", async () => {
    const { database, close } = await openDatabase();
    const jobs: JobCall[] = [];
    const calls: string[] = [];
    try {
      const site = await createCmsSiteService(database).create({ defaultLocale: "en", supportedLocales: ["en"], defaultCurrency: "usd" });
      const page = await createPage(database, await createModule(database, site.id), "/open");
      const sites = createCmsSiteService(database, undefined, undefined, () => queueOf(jobs));
      const added = await sites.update(site.id, { expectedRevision: site.revision, supportedLocales: ["en", "zh-cn"] });
      assert.ok(added);
      await runSeoSyncLocales({ database, queue: queueOf(jobs) }, {});
      const fill = jobs.find((job) => job.key === cmsSeoFillPageJob.key);
      await runSeoFillPage(
        { database, ai: aiOf(true, calls, (prompt) => generated(prompt)) },
        { pageId: page.pageId, attemptId: fill?.payload.attemptId ?? "" },
      );
      const removed = await sites.update(added.id, { expectedRevision: added.revision, supportedLocales: ["en"] });
      assert.ok(removed);
      await database.prepare(
        "insert into cms_page_locales (page_id, locale, content_json, revision) values (?, ?, ?, 1)",
      ).bind(page.pageId, "zh-cn", "{\"slots\":{\"kept\":true}}").run();
      await database.prepare("update cms_seo_locale_removals set removed_at = ? where locale = ?").bind("2026-10-01T00:00:00.000Z", "zh-cn").run();
      const seoKey = `seo-locale:${page.pageId}:zh-cn`;
      const slotKey = `page-locale:${page.pageId}:zh-cn`;
      const stored = new Map<string, string>([[seoKey, "stale-seo"], [slotKey, "stale-slot"]]);
      let failed = false;
      let lists = 0;
      const cache = {
        async get(key: string) { return stored.get(key) ?? null; },
        async put(key: string, value: string) {
          if (!failed) {
            failed = true;
            throw new Error("cache put failed");
          }
          stored.set(key, value);
        },
        async delete(key: string) { stored.delete(key); },
        async getMany(keys: readonly string[]) { return Promise.all(keys.map((key: string) => this.get(key))); },
        async list() { lists += 1; return [...stored.keys()]; },
      };
      const now = "2026-11-05T00:00:00.000Z";
      await assert.rejects(() => runSeoLocaleReconcile({ database, cache, queue: queueOf(jobs), ai: aiOf(true, calls) }, now), /cache put failed/);
      assert.equal(await titleOf(database, page.pageId, "zh-cn"), undefined);
      assert.equal(await pageLocaleOf(database, page.pageId, "zh-cn"), undefined);
      assert.ok(await database.prepare("select locale from cms_seo_locale_removals where locale = ?").bind("zh-cn").first());
      assert.equal(stored.get(seoKey), "stale-seo");
      await runSeoSyncLocales({ database, queue: queueOf(jobs) }, {}, now);
      assert.equal(await runSeoLocaleReconcile({ database, cache, queue: queueOf(jobs), ai: aiOf(true, calls) }, now), true);
      assert.equal(await database.prepare("select locale from cms_seo_locale_removals where locale = ?").bind("zh-cn").first(), null);
      assert.equal(stored.get(seoKey), "null");
      assert.equal(stored.get(slotKey), "null");
      assert.ok(stored.get(documentGenerationKey));
      assert.equal(lists, 0);
    } finally {
      await close();
    }
  });
});

type JobCall = Readonly<{ key: string; payload: { pageId?: string; attemptId?: string; cursor?: string } }>;

function queueOf(jobs: JobCall[], fail = false, reject?: (input: { job: { key: string } }) => boolean): Queue {
  return testDouble<Queue>({
    async enqueue(input) {
      if (fail || reject?.(input)) throw new Error("Queue unavailable");
      jobs.push({ key: input.job.key, payload: input.payload as JobCall["payload"] });
      return { jobId: crypto.randomUUID(), jobKey: input.job.key, queueKey: "default", delivery: "persistent", status: "recorded" };
    },
  });
}

function startWorkOnRunningCheck(database: Database, start: () => Promise<unknown>): Database {
  return interceptRunningCheck(database, start);
}

function readdOnRunningCheck(database: Database, readd: () => Promise<unknown>): Database {
  return interceptRunningCheck(database, readd);
}

function interceptRunningCheck(database: Database, duringCheck: () => Promise<unknown>): Database {
  let fired = false;
  return {
    prepare(query: string) {
      const statement = database.prepare(query);
      if (!matchesQueryPrefix(query, "select 1 as running from cms_seo_locale_work")) return statement;
      return {
        bind(...values: readonly unknown[]) {
          const bound = statement.bind(...values);
          return {
            async first() {
              const row = await bound.first();
              if (!fired) {
                fired = true;
                await duringCheck();
              }
              return row;
            },
            all: () => bound.all(),
            run: () => bound.run(),
            bind: (...next: readonly unknown[]) => bound.bind(...next),
          };
        },
      };
    },
    batch: (statements) => database.batch(statements),
  } as Database;
}

function pageId(index: number) {
  return `00000000-0000-4000-8000-${index.toString(16).padStart(12, "0")}`;
}

function memoryCache(stored = new Map<string, string>()) {
  return {
    async get(key: string) { return stored.get(key) ?? null; },
    async put(key: string, value: string) { stored.set(key, value); },
    async delete(key: string) { stored.delete(key); },
    async getMany(keys: readonly string[]) { return Promise.all(keys.map((key: string) => this.get(key))); },
    async list() { return [...stored.keys()]; },
  };
}

function failOnceCache() {
  let failed = false;
  const cache = memoryCache();
  return {
    ...cache,
    async put(key: string, value: string) {
      if (!failed) {
        failed = true;
        throw new Error("cache put failed");
      }
      await cache.put(key, value);
    },
  };
}

function failOnceOnWorkDelete(database: Database): Database {
  let failed = false;
  return new Proxy(database, {
    get(target, property, receiver) {
      if (property !== "prepare") return Reflect.get(target, property, receiver);
      return (sql: string) => {
        const statement = target.prepare(sql);
        if (!matchesQueryPrefix(sql, "delete from cms_seo_locale_work where page_id = ? and locale = ? and attempt_id = ?")) return statement;
        return new Proxy(statement, {
          get(statementTarget, statementProperty, statementReceiver) {
            if (statementProperty !== "bind") return Reflect.get(statementTarget, statementProperty, statementReceiver);
            return (...values: unknown[]) => {
              const bound = statementTarget.bind(...values);
              return new Proxy(bound, {
                get(boundTarget, boundProperty, boundReceiver) {
                  if (boundProperty !== "run") return Reflect.get(boundTarget, boundProperty, boundReceiver);
                  return () => {
                    if (!failed) {
                      failed = true;
                      throw new Error("work delete failed");
                    }
                    return boundTarget.run();
                  };
                },
              });
            };
          },
        });
      };
    },
  });
}

async function createModule(database: Awaited<ReturnType<typeof openDatabase>>["database"], siteId: string) {
  const module = await createCmsModuleService(database).create(siteId, { key: "page", name: "Pages", type: "page", routePrefix: "" });
    await installEntityFixture(database, module.id, { key: module.key });
  return module.id;
}

async function createPage(database: Awaited<ReturnType<typeof openDatabase>>["database"], moduleId: string, routeKey: string) {
  const entry = await createCmsEntryService(database).create(moduleId, { page: { routeKey, templateKey: "page" } });
  assert.ok(entry.page);
  return { pageId: entry.page.id };
}

async function titleOf(database: Awaited<ReturnType<typeof openDatabase>>["database"], pageId: string, locale: string) {
  return (await database.prepare("select title from cms_seo_locales where page_id = ? and locale = ?").bind(pageId, locale).first<{ title: string | null }>())?.title;
}

async function pageLocaleOf(database: Awaited<ReturnType<typeof openDatabase>>["database"], pageId: string, locale: string) {
  return (await database.prepare("select locale from cms_page_locales where page_id = ? and locale = ?").bind(pageId, locale).first<{ locale: string }>())?.locale;
}

async function workOf(database: Awaited<ReturnType<typeof openDatabase>>["database"], pageId: string, locale: string) {
  return database.prepare(
    "select state, attempt_count, next_attempt_at, updated_at from cms_seo_locale_work where page_id = ? and locale = ?",
  ).bind(pageId, locale).first<{ state: string; attempt_count: number; next_attempt_at: string; updated_at: string }>();
}

async function openDatabase() {
  const directory = await mkdtemp(join(tmpdir(), "sitenera-cms-seo-fill-"));
  const database = createSqliteDatabase(join(directory, "cms.sqlite"), await loadSqliteConstructor());
  database.execute(renderSqlSchema([...cmsTables, ...configTables]));
  return {
    database,
    async close() {
      database.close();
      await rm(directory, { recursive: true, force: true });
    },
  };
}
