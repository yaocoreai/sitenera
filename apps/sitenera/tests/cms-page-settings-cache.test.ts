import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { openCache } from "@platform/cache/index.ts";
import type { Cache, Database } from "@platform/capability/contracts.ts";
import { createWorkersD1Database, type D1DatabaseBinding } from "@platform/database/d1.ts";
import { createPostgresDatabase, loadPgPool } from "@platform/database/postgres.ts";
import { createSqliteDatabase, loadSqliteConstructor } from "@platform/database/sqlite.ts";
import { createCmsConsentService } from "@service/features/cms/consent/service.ts";
import { createCmsEntryService } from "@service/features/cms/entry/service.ts";
import { createCmsModuleService } from "@service/features/cms/module/service.ts";
import { createPublicPageService, refreshPublishedConsent, refreshPublishedSeo } from "@service/features/cms/page/service.ts";
import { createCmsSeoService } from "@service/features/cms/seo/service.ts";
import { cmsConfigFrom, cmsSiteSeoConfigKey } from "@service/features/cms/site/document.ts";
import { createCmsSiteService, patchCmsSiteRecord } from "@service/features/cms/site/service.ts";
import { migrateDatabase } from "../scripts/db/run.ts";
import { installEntityFixture } from "./cms-entity-fixture.ts";

const projectRoot = resolve(import.meta.dirname, "../../..");
const settingKeys = ["consent", "seo"];
const fillKeys = settingKeys.map(key => key + ":read-fill");

test("published Payload settings win over late SQLite and file-cache fills", { timeout: 60_000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), "sitenera-cms-settings-"));
  const database = createSqliteDatabase(join(directory, "site.sqlite"), await loadSqliteConstructor());
  try {
    const environment = { CACHE_DIR: join(directory, "cache") };
    await verifySettings(t, database, await openCache("standalone", environment), await openCache("standalone", environment));
  } finally {
    database.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("published Payload settings win over late D1 and KV fills", { timeout: 60_000 }, async t => {
  const runtime = new Miniflare(convertV4MiniflareOptions({
    modules: true,
    script: "export default { fetch() { return new Response('ok') } }",
    compatibilityDate: "2026-08-27",
    d1Databases: ["DB"],
    kvNamespaces: ["SERVICE_CACHE"],
  }));
  try {
    const binding = await runtime.getD1Database("DB");
    const batches: string[][] = [];
    type Statement = ReturnType<D1DatabaseBinding["prepare"]>;
    type BindingStatement = ReturnType<typeof binding.prepare>;
    const originals = new WeakMap<Statement, { statement: BindingStatement; sql: string }>();
    function record(statement: BindingStatement, sql: string): Statement {
      const wrapped: Statement = {
        bind: (...values) => record(statement.bind(...values), sql),
        first: () => statement.first(),
        all: () => statement.all(),
        run: () => statement.run(),
      };
      originals.set(wrapped, { statement, sql });
      return wrapped;
    }
    const database = createWorkersD1Database({
      prepare: sql => record(binding.prepare(sql), sql),
      batch(statements) {
        const batch = statements.map(statement => originals.get(statement)!);
        batches.push(batch.map(item => item.sql));
        return binding.batch(batch.map(item => item.statement));
      },
    });
    const environment = { SERVICE_CACHE: await runtime.getKVNamespace("SERVICE_CACHE") };
    await verifySettings(t, database, await openCache("workers", environment), await openCache("workers", environment), batches);
  } finally {
    await runtime.dispose();
  }
});

const postgresUrl = process.env.TEST_CMS_SETTINGS_POSTGRES_URL;
const redisUrl = process.env.TEST_CMS_SETTINGS_REDIS_URL;
test("published Payload settings win over late PostgreSQL and Redis fills", {
  skip: !postgresUrl || !redisUrl,
  timeout: 60_000,
}, async t => {
  const database = createPostgresDatabase(postgresUrl!, await loadPgPool());
  try {
    const environment = { CACHE_REDIS_URL: redisUrl, APP_NAME: `test-cms-settings-${crypto.randomUUID()}` };
    await verifySettings(t, database, await openCache("container", environment), await openCache("container", environment));
  } finally {
    await database.close();
  }
});

type Settings = Readonly<{ maxAgeDays: number | null; title: string | null }>;

async function verifySettings(t: TestContext, database: Database, reader: Cache, publisher: Cache, d1Batches?: string[][]) {
  await migrateDatabase(database, projectRoot);
  const host = "settings.example";
  const site = await createCmsSiteService(database).create({
    defaultLocale: "en", supportedLocales: ["en"], defaultCurrency: "usd",
    domains: [{ host, canonicalPolicy: "independent" }],
  });
  const themeId = crypto.randomUUID();
  const now = new Date().toISOString();
  await database.prepare("insert into cms_themes (id,name,content_json,revision,created_at,updated_at) values (?,?,?,1,?,?)")
    .bind(themeId, "Theme", "{}", now, now).run();
  await patchCmsSiteRecord(database, { publishedThemeId: themeId });
  await database.prepare("insert into cms_theme_templates (id,theme_id,key,name,content_json,revision,created_at,updated_at) values (?,?,?,?,?,1,?,?)")
    .bind(crypto.randomUUID(), themeId, "home", "Home", "{}", now, now).run();
  const module = await createCmsModuleService(database).create(site.id, {
    key: "page", name: "Page", type: "page", routePrefix: "", defaultTemplateKey: "home",
  });
  await installEntityFixture(database, module.id, { key: module.key, entryProperties: [{ key: "title", type: "text", summary: "title" }] });
  await createCmsEntryService(database).create(module.id, { page: { routeKey: "/", templateKey: "home" } });

  const consent = createCmsConsentService(database);
  const seo = createCmsSeoService(database);
  const empty = { maxAgeDays: null, title: null };
  const first = { maxAgeDays: 30, title: "First SEO title" };
  const updated = { maxAgeDays: 60, title: "Updated SEO title" };
  const read = async (cache = reader): Promise<Settings> => {
    const page = await createPublicPageService(database, cache).get({ host, path: "/" });
    assert.equal(page.kind, "page");
    const policy = page.consent as { maxAgeDays: number } | null;
    const template = page.seo as { title: string } | null;
    return { maxAgeDays: policy?.maxAgeDays ?? null, title: template?.title ?? null };
  };
  const save = async (next: Settings) => {
    const [currentConsent, currentSeo] = await Promise.all([consent.read(site.id), seo.readSite()]);
    await consent.update(site.id, {
      ...(currentConsent?.revision == null ? {} : { expectedRevision: currentConsent.revision }),
      consent: next.maxAgeDays === null ? null : {
        consentPolicy: { reference: "module.page", id: "policy" }, maxAgeDays: next.maxAgeDays, version: 1,
      },
    });
    if (next.title === null) await cmsConfigFrom(database).delete(cmsSiteSeoConfigKey);
    else if (currentSeo) await seo.updateSite({ expectedRevision: currentSeo.revision, content: { title: next.title } });
    else await seo.ensureSite({ title: next.title });
  };
  const publish = async (next: Settings) => {
    await save(next);
    await refreshPublishedConsent(database, publisher, site.id);
    await refreshPublishedSeo(database, publisher);
  };

  const readerWithFailedFill: Cache = {
    ...reader,
    async put(key, value, options) {
      if (fillKeys.includes(key)) throw new Error("Settings cache fill is unavailable");
      await reader.put(key, value, options);
    },
  };
  assert.deepEqual(await read(readerWithFailedFill), empty);
  assert.deepEqual(await reader.getMany(fillKeys), [null, null]);
  assert.deepEqual(await read(), empty);
  assert.deepEqual(await reader.getMany(fillKeys), ["null", "null"]);
  assert.deepEqual(await read(), empty);

  await t.test("first publication wins over late empty results", async () => {
    await Promise.all([...settingKeys, ...fillKeys].map(key => publisher.delete(key)));
    const filling = Promise.withResolvers<void>();
    const released = Promise.withResolvers<void>();
    const waiting = new Set<string>();
    const delayedReader: Cache = {
      ...reader,
      async put(key, value, options) {
        if (fillKeys.includes(key)) {
          waiting.add(key);
          if (waiting.size === fillKeys.length) filling.resolve();
          await released.promise;
        }
        await reader.put(key, value, options);
      },
    };
    const pending = read(delayedReader);
    try {
      await Promise.race([filling.promise, pending.then(() => assert.fail("Expected a delayed settings cache fill"))]);
      await publish(first);
      assert.deepEqual(await read(), first);
      const published = await reader.getMany(settingKeys);
      released.resolve();
      assert.deepEqual(await pending, empty);
      assert.deepEqual(await reader.getMany(settingKeys), published);
      assert.deepEqual(await read(), first);
    } finally {
      released.resolve();
      await pending;
    }
  });

  await t.test("a cold positive read leaves publication keys and temporary keys alone", async () => {
    await Promise.all([...settingKeys, ...fillKeys].map(key => publisher.delete(key)));
    assert.deepEqual(await read(), first);
    assert.deepEqual(await reader.getMany([...settingKeys, ...fillKeys]), [null, null, null, null]);
  });

  await t.test("a legacy clear takes effect with stale positive temporary values present", async () => {
    await publish(updated);
    assert.deepEqual(await read(), updated);
    const published = await publisher.getMany(settingKeys);
    await Promise.all(fillKeys.map((key, index) => publisher.put(key, published[index]!)));
    await save(empty);
    await Promise.all(settingKeys.map(key => publisher.delete(key)));
    assert.deepEqual(await read(), empty);
    assert.deepEqual(await reader.getMany(fillKeys), ["null", "null"]);
    assert.deepEqual(await read(), empty);
    await publish(first);
    assert.deepEqual(await read(), first);
    await publish(empty);
    assert.deepEqual(await read(), empty);
    assert.deepEqual(await reader.getMany(settingKeys), ["null", "null"]);
  });
  if (!reader.readsKeysIndividually) await t.test("one resource recheck sees settings published after the initial batch", async () => {
    await Promise.all([...settingKeys, ...fillKeys].map(key => publisher.delete(key)));
    const layout = `layout:${themeId}`;
    const template = `template:${themeId}:home`;
    const rechecks: string[][] = [];
    let initialRead = false;
    const publishingReader: Cache = {
      ...reader,
      async getMany(keys) {
        const values = await reader.getMany(keys);
        if (!initialRead && keys.includes("seo-modules") && keys.includes(template)) {
          initialRead = true;
          await publish(updated);
        } else if (initialRead && keys.includes("consent:read-fill")) {
          rechecks.push([...keys]);
        }
        return values;
      },
    };
    assert.deepEqual(await read(publishingReader), updated);
    assert.equal(initialRead, true);
    assert.deepEqual(rechecks.map(keys => keys.toSorted()), [
      [layout, template, ...settingKeys].flatMap(key => [key, key + ":read-fill"]).sort(),
    ]);
    await publish(empty);
  });
  if (d1Batches) await t.test("batches the cold route and module catalog", async () => {
    await Promise.all((await publisher.list()).map(key => publisher.delete(key)));
    d1Batches.length = 0;
    const page = await createPublicPageService(database, reader, undefined, { snapshots: true }).get({ host, path: "/" });
    assert.equal(page.kind, "page");
    assert.equal(d1Batches.filter(batch =>
      batch.some(sql => /from "cms_pages" where \("route_path" =/.test(sql)) &&
      batch.some(sql => /from cms_modules order by/.test(sql)),
    ).length, 1);
  });
}
