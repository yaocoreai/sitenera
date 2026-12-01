import assert from "node:assert/strict";
import { fork, type ChildProcess } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test, { type TestContext } from "node:test";
import { build } from "esbuild";
import { resolveThemeDirectory } from "../../../packages/platform/environment/theme-directory.mjs";
import { applicationDatabaseSchema } from "../../../database/schema.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import { createSqliteDatabase, loadSqliteConstructor } from "@platform/database/sqlite.ts";
import { openCache } from "@platform/cache/standalone.ts";
import { documentGenerationKey } from "@platform/http/cache-control.ts";
import type { JsonValue } from "@platform/schema/index.ts";
import type { Storage } from "@service/common/storage/contracts.ts";
import { runTranslateKey } from "@service/common/translation/run.ts";
import type { TranslationTranslateKeyPayload } from "@service/common/translation/jobs.ts";
import { createTranslationService, readTranslationSource } from "@service/common/translation/service.ts";
import { applyCmsTranslationRecord } from "@service/features/cms/background.ts";
import { reconcileFixedTranslations } from "@service/features/cms/entry/fixed-translation-sync.ts";
import { saveFixedModuleValues } from "@service/features/cms/module/fixed-fields.ts";
import { deleteAssetExtension, updateAssetExtension } from "@service/features/cms/asset/controller.ts";
import { createCmsAssetService } from "@service/features/cms/asset/service.ts";
import { createCmsSiteService } from "@service/features/cms/site/service.ts";
import { createCmsModuleService } from "@service/features/cms/module/service.ts";
import { reconcileEntityTranslations } from "@service/features/cms/entry/entity-translation-sync.ts";
import { saveFixedEntryValues } from "@service/features/cms/entry/fixed-entry-service.ts";
import { ownerTranslationKey } from "@service/features/cms/field/owner-translation.ts";
import { createCmsEntryService } from "@service/features/cms/entry/service.ts";
import { installEntityFixture } from "./cms-entity-fixture.ts";
import { readCmsTranslationStates, reconcileCmsTranslationSources } from "@service/features/cms/translation-sources.ts";
import { translatePageDocuments } from "@service/features/cms/page/fields.ts";
import type { RequestContext } from "@service/common/route/controller.ts";
import { getPublicPage } from "@service/features/cms/page/controller.ts";
import { createPublicPageService, type PublicPagePayload } from "@service/features/cms/page/service.ts";
import { createCmsThemeService } from "@service/features/cms/theme/service.ts";
import { layoutDetailBase, pageDetailBase } from "@service/features/cms/theme/details.ts";

const processTimeoutMs = 30_000;
let actorDirectory: string | undefined;
let actorEntry: string;

test.after(async () => {
  if (actorDirectory) await rm(actorDirectory, { recursive: true, force: true });
});

test.before(async () => {
  const root = resolve(import.meta.dirname, "../../..");
  actorDirectory = await mkdtemp(join(import.meta.dirname, ".translation-actors-"));
  actorEntry = join(actorDirectory, "entry.mjs");
  await build({
    stdin: {
      contents: 'import "../src/boot.ts";\nimport "./cms-translation-process-fixture.ts";',
      resolveDir: import.meta.dirname,
      loader: "ts",
    },
    outfile: actorEntry,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    packages: "external",
    alias: {
      "@platform": resolve(root, "packages/platform"),
      "@service": resolve(root, "packages/service"),
      "@sitenera": resolve(root, "apps/sitenera/src"),
      "@theme": resolveThemeDirectory(resolve(root, "packages"), process.env.THEME_DIR).directory,
    },
  });
});

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "cms-translation-process-"));
  const cacheDir = join(root, "cache");
  const database = createSqliteDatabase(join(root, "cms.sqlite"), await loadSqliteConstructor());
  const cache = await openCache({ CACHE_DIR: cacheDir });
  const children: ChildProcess[] = [];
  t.after(async () => {
    await Promise.all(children.map(child => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      return new Promise<void>(resolve => {
        child.once("exit", () => resolve());
        child.kill();
      });
    }));
    database.close();
    await rm(root, { recursive: true, force: true });
  });
  database.execute(renderSqlSchema(applicationDatabaseSchema));

  function actor(action: string, id = "") {
    const child = fork(actorEntry, [root, action, id], {
      env: { PATH: process.env.PATH, CACHE_DIR: cacheDir, SERVICE_DEPLOYMENT: "standalone" },
      execArgv: [],
    });
    children.push(child);
    const paused = Promise.withResolvers<void>();
    const result = Promise.withResolvers<unknown>();
    child.on("message", (message: { paused?: boolean; value?: unknown; error?: string }) => {
      if (message.paused) paused.resolve();
      else if (message.error) {
        const error = new Error(message.error);
        paused.reject(error);
        result.reject(error);
      } else result.resolve(message.value);
    });
    child.on("exit", (code, signal) => {
      const error = new Error(`Actor ${action} exited with ${code ?? signal}`);
      paused.reject(error);
      result.reject(error);
    });
    void paused.promise.catch(() => {});
    void result.promise.catch(() => {});
    return { paused: paused.promise, result: result.promise, resume: () => child.send("resume") };
  }

  const translation = createTranslationService({ database, cache });
  const site = await createCmsSiteService(database, () => translation).create({
    defaultLocale: "en", supportedLocales: ["en", "fr", "de"], defaultCurrency: "usd",
    domains: [{ host: "local.example", canonicalPolicy: "independent" }],
  });
  return { database, cache, cacheDir, actor, translation, site };
}

test("a translation published in another process rejects old HTML and preserves other locales", { timeout: processTimeoutMs }, async t => {
  const { actor, translation } = await fixture(t);
  await translation.submit("site", "cms.layout.site.concurrent", { caption: "Old" });
  await actor("seed-render").result;
  const old = actor("old-render");
  await old.paused;
  const generation = await actor("publish").result;
  assert.equal(typeof generation, "string");
  old.resume();
  await old.result;
  assert.deepEqual(await actor("read-render").result, { french: "New markup", german: "German" });
});

test("a cold draft read in another process cannot hide a newly published locale", { timeout: processTimeoutMs }, async t => {
  const { actor, database, site } = await fixture(t);
  const module = await createCmsModuleService(database).create(site.id, { key: "page", name: "Pages", type: "page", routePrefix: "" });
  await installEntityFixture(database, module.id, { key: "page" });
  const entry = await createCmsEntryService(database).create(module.id, { page: { routeKey: "/example", templateKey: "page" } });
  const pageId = entry.page!.id;
  await createCmsThemeService(database).createPageLocale(pageId, "fr");
  const old = actor("old-locale-read", pageId);
  await old.paused;
  await actor("publish-locale", pageId).result;
  old.resume();
  assert.equal(await old.result, null);
  assert.deepEqual(await actor("read-locale", pageId).result, { messages: { title: "Published" } });
});

test("a delayed locale draft cannot store a snapshot after another process saves the page", { timeout: processTimeoutMs }, async t => {
  const { actor, database, site, translation } = await fixture(t);
  const module = await createCmsModuleService(database).create(site.id, { key: "page", name: "Pages", type: "page", routePrefix: "" });
  await installEntityFixture(database, module.id, { key: "page" });
  const entry = await createCmsEntryService(database).create(module.id, { page: { routeKey: "/draft", templateKey: "page" } });
  const pageId = entry.page!.id;
  const key = pageDetailBase(site.id, module.id, entry.id);
  const themes = createCmsThemeService(database, { translation });
  const save = (expectedRevision: number, title: string) => themes.updatePageDocument({
    pageId, entryId: entry.id, expectedRevision,
    contentJson: JSON.stringify({ messages: { title }, settings: { themeColor: title } }),
    translationJson: JSON.stringify({ messages: { title } }),
  });
  const catalog = async () => { throw new Error("Unexpected theme catalog read"); };
  const initial = await save(entry.revision, "Old");
  await reconcileCmsTranslationSources(database, translation, catalog);
  await translation.put({ key, locale: "fr", value: { messages: { title: "Ancien" } }, origin: "translated" });

  const draft = actor("create-draft-before-commit", pageId);
  await draft.paused;
  await save(initial.revision, "New");
  await reconcileCmsTranslationSources(database, translation, catalog);
  await translation.put({ key, locale: "fr", value: { messages: { title: "Nouveau" } }, origin: "translated" });
  draft.resume();
  await assert.rejects(draft.result, /CMS page changed while creating the locale draft/);
  assert.deepEqual(await themes.listPageLocales(pageId), []);

  const current = await themes.createPageLocale(pageId, "fr");
  assert.deepEqual(JSON.parse(current.contentJson), { messages: { title: "Nouveau" }, settings: { themeColor: "New" } });
});

test("a source worker paused in another process cannot resurrect a deleted asset", { timeout: processTimeoutMs }, async t => {
  const { actor, database, cache, site } = await fixture(t);
  const assets = createCmsAssetService(database, {} as Storage, cache);
  const remote = (await assets.listSources(site.id)).find(source => source.key === "remote-url")!;
  const image = await assets.createExtension(remote.id, { type: "image", resourceId: "https://example.com/test.png", alt: "Old caption" });
  const old = actor("old-source-worker", image.extensionId);
  await old.paused;
  await actor("remove-asset", image.extensionId).result;
  old.resume();
  await old.result;
  assert.equal(await actor("read-source", image.extensionId).result, null);
});

test("a cold layout read in another process cannot overwrite a saved layout", { timeout: processTimeoutMs }, async t => {
  const { actor, database, site } = await fixture(t);
  const themes = createCmsThemeService(database);
  const layout = await themes.createInitial(site.id, "Layout");
  await themes.ensureInstance({ themeId: layout.id, instanceKey: "page", name: "Page" });
  const module = await createCmsModuleService(database).create(site.id, { key: "page", name: "Pages", type: "page", routePrefix: "" });
  await installEntityFixture(database, module.id, { key: "page" });
  await createCmsEntryService(database).create(module.id, { status: "active", page: { routeKey: "/example", templateKey: "page" } });

  const old = actor("old-layout-read", layout.id);
  await old.paused;
  await actor("save-layout", layout.id).result;
  old.resume();
  await old.result;
  assert.deepEqual(await actor("read-layout", layout.id).result, { settings: { title: "Current layout" } });
});

test("an older publisher cannot replace a newer translation cache record", { timeout: processTimeoutMs }, async t => {
  const { actor, translation } = await fixture(t);
  await translation.submit("site", "cms.layout.site.concurrent", { caption: "Source" });
  const old = actor("slow-publish");
  await old.paused;
  await actor("publish").result;
  old.resume();
  await old.result;
  assert.deepEqual(await actor("read-translation").result, { caption: "Nouveau" });
  assert.deepEqual(await actor("read-render").result, {});
});

test("asset retirement removes a translation published while cleanup is in flight", { timeout: processTimeoutMs }, async t => {
  const { actor, database, cache, site, translation } = await fixture(t);
  const assets = createCmsAssetService(database, {} as Storage, cache);
  const remote = (await assets.listSources(site.id)).find(source => source.key === "remote-url")!;
  const image = await assets.createExtension(remote.id, { type: "image", resourceId: "https://example.com/test.png", alt: "Caption" });
  const key = "cms.storage." + image.extensionId;
  await reconcileCmsTranslationSources(database, translation, async () => { throw new Error("Unexpected theme catalog read"); });
  assert.ok(await translation.readSource(key));
  await translation.put({ key, locale: "de", value: { alt: "Bild" }, origin: "translated" });

  const retiring = actor("retire-asset-with-paused-clear", image.extensionId);
  await retiring.paused;
  await actor("publish-asset-translation", image.extensionId).result;
  retiring.resume();
  assert.deepEqual(await retiring.result, { failed: 0 });
  assert.equal(await translation.readSource(key), undefined);
  assert.equal(await database.prepare("select revision from translation_records where key=?").bind(key).first(), null);
  assert.equal(await translation.get(key, "fr"), undefined);
  assert.equal(await translation.get(key, "de"), undefined);
});

test("recovering translation work does not dispatch an asset with cleared copy", async t => {
  const { database, cache, site, translation } = await fixture(t);
  const assets = createCmsAssetService(database, {} as Storage, cache);
  const remote = (await assets.listSources(site.id)).find(source => source.key === "remote-url")!;
  const image = await assets.createExtension(remote.id, {
    type: "image", resourceId: "https://example.com/test.png", alt: "Caption",
  });
  const key = "cms.storage." + image.extensionId;
  const catalog = async () => { throw new Error("Unexpected theme catalog read"); };
  await reconcileCmsTranslationSources(database, translation, catalog);
  const cleared = await assets.updateExtension(image.extensionId, { expectedRevision: image.revision, alt: null });

  const jobs: unknown[] = [];
  const worker = createTranslationService({
    database, cache, queue: { async enqueue(job: unknown) { jobs.push(job); } } as never,
  });
  await worker.retry({ key });
  assert.deepEqual(jobs, []);
  await reconcileCmsTranslationSources(database, worker, catalog);
  await worker.retry({ key });
  assert.deepEqual(jobs, []);
  assert.equal(await database.prepare("select state from translation_work where key=?").bind(key).first(), null);
  assert.equal((await worker.progress()).declared.targets, 0);
  const emptySource = await worker.readSource(key);
  assert.deepEqual(emptySource?.source, {});
  await assets.updateExtension(image.extensionId, { expectedRevision: cleared.revision, alt: "Restored caption" });
  await reconcileCmsTranslationSources(database, worker, catalog);
  assert.equal(jobs.length, 2);
  assert.equal((await worker.progress()).declared.targets, 2);
  assert.equal((await worker.readSource(key))?.version, emptySource!.version + 1);
});

test("retrying copied asset translation preserves a destination edit after source commit", async t => {
  const { database, cache, site, translation } = await fixture(t);
  const assets = createCmsAssetService(database, {} as Storage, cache);
  const remote = (await assets.listSources(site.id)).find(source => source.key === "remote-url")!;
  const original = await assets.createExtension(remote.id, {
    type: "image", resourceId: "https://example.com/original.png", alt: "Caption",
  });
  const catalog = async () => { throw new Error("Unexpected theme catalog read"); };
  await reconcileCmsTranslationSources(database, translation, catalog);
  await translation.put({
    key: "cms.storage." + original.extensionId, locale: "fr", value: { alt: "Original" }, origin: "translated",
  });
  const copy = await assets.createExtension(remote.id, {
    type: "image", resourceId: "https://example.com/copy.png", alt: "Caption",
    copyTranslationFromExtensionId: original.extensionId,
  });
  const key = "cms.storage." + copy.extensionId;
  assert.deepEqual(await reconcileCmsTranslationSources(database, {
    ...translation,
    async submitGuarded(...args) {
      await translation.submitGuarded(...args);
      throw new Error("Worker stopped after source commit");
    },
  }, catalog), { failed: 1 });
  assert.deepEqual((await translation.get(key, "fr"))?.value, { alt: "Original" });
  const edited = await translation.put({ key, locale: "fr", value: { alt: "Edited" }, origin: "translated" });
  await translation.put({
    key: "cms.storage." + original.extensionId, locale: "de", value: { alt: "Neu" }, origin: "translated",
  });
  assert.deepEqual(await reconcileCmsTranslationSources(database, translation, catalog), { failed: 0 });
  const record = await translation.get(key, "fr");
  assert.deepEqual(record?.value, { alt: "Edited" });
  assert.equal(record?.revision, edited.revision);
  assert.deepEqual((await translation.get(key, "de"))?.value, { alt: "Neu" });
});

test("a previously failed CMS source keeps its turn while new saves fill the next scan", async t => {
  const { database, cache, site, translation } = await fixture(t);
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-01-01T00:00:00Z") });
  const assets = createCmsAssetService(database, {} as Storage, cache);
  const remote = (await assets.listSources(site.id)).find(source => source.key === "remote-url")!;
  const create = (name: string) => assets.createExtension(remote.id, {
    type: "image", resourceId: `https://example.com/${name}.png`, alt: name,
  });
  const earlier = await create("Earlier");
  const key = "cms.storage." + earlier.extensionId;
  const catalog = async () => { throw new Error("Unexpected theme catalog read"); };
  assert.deepEqual(await reconcileCmsTranslationSources(database, {
    ...translation,
    async submitGuarded() { throw new Error("Translation storage temporarily unavailable"); },
  }, catalog, 1), { failed: 1 });
  assert.equal(await translation.readSource(key), undefined);

  t.mock.timers.tick(60_000);
  const newer = await create("Newer");
  const newerKey = "cms.storage." + newer.extensionId;
  assert.deepEqual(await reconcileCmsTranslationSources(database, translation, catalog, 1), { failed: 0 });
  assert.deepEqual((await translation.readSource(key))?.source, { alt: "Earlier" });
  assert.equal(await translation.readSource(newerKey), undefined);

  assert.deepEqual(await reconcileCmsTranslationSources(database, translation, catalog, 1), { failed: 0 });
  assert.deepEqual((await translation.readSource(newerKey))?.source, { alt: "Newer" });
});

test("overlapping layout workers confirm the source written by the current attempt", { timeout: processTimeoutMs }, async t => {
  const { actor, database, site, translation } = await fixture(t);
  const themes = createCmsThemeService(database);
  const layout = await themes.createInitial(site.id, "Layout");
  await themes.update(layout.id, {
    expectedRevision: layout.revision,
    contentJson: JSON.stringify({ settings: { title: "Title", subtitle: "Subtitle" } }),
  });
  const key = layoutDetailBase(site.id, layout.id);
  const old = actor("project-layout-first", layout.id);
  await old.paused;
  assert.deepEqual((await translation.readSource(key))?.source, { settings: { title: "Title" } });

  const current = actor("project-layout-second", layout.id);
  await current.paused;
  const source = await readTranslationSource(database, key);
  assert.deepEqual(source?.source, { settings: { subtitle: "Subtitle" } });
  old.resume();
  await old.result;
  assert.equal((await readCmsTranslationStates(database, [key])).get(key)?.state, "pending");

  current.resume();
  await current.result;
  assert.deepEqual((await readCmsTranslationStates(database, [key])).get(key), {
    key, state: "ready", source_checksum: source?.checksum,
  });
  await translation.put({
    key, locale: "fr", value: { settings: { subtitle: "Sous-titre" } }, origin: "translated",
  });
  const result = await translatePageDocuments(database, translation, { ...site, siteId: site.id }, "fr", [key]);
  assert.equal(result.complete, true);
  assert.deepEqual(result.value(key), { settings: { subtitle: "Sous-titre" } });
});

test("a public page reads database translations without refilling an unavailable translation cache", async t => {
  const { database, cache, site, translation } = await fixture(t);
  const themes = createCmsThemeService(database);
  const layout = await themes.createInitial(site.id, "Layout");
  await themes.update(layout.id, {
    expectedRevision: layout.revision,
    contentJson: '{"settings":{"title":"Welcome"}}',
    translationJson: '{"settings":{"title":"Welcome"}}',
  });
  await themes.ensureInstance({ themeId: layout.id, instanceKey: "page", name: "Page" });
  const module = await createCmsModuleService(database).create(site.id, { key: "page", name: "Pages", type: "page", routePrefix: "" });
  await installEntityFixture(database, module.id, { key: "page" });
  await createCmsEntryService(database).create(module.id, { status: "active", page: { routeKey: "/welcome", templateKey: "page" } });
  const key = layoutDetailBase(site.id, layout.id);
  await reconcileCmsTranslationSources(database, translation, async () => ({
    layout: { settings: [], messages: {} }, templates: [], sections: [],
  }));
  await translation.put({
    key, locale: "fr", value: { settings: { title: "Bienvenue" } }, origin: "translated",
  });

  let refills = 0;
  const reader = createTranslationService({
    database,
    cache: {
      ...cache,
      async get() { return null; },
      async getMany(keys) { return keys.map(() => null); },
      async put() { refills += 1; throw new Error("Translation cache is unavailable"); },
    },
  });
  const page = await createPublicPageService(database, undefined, reader).get({
    host: "local.example", path: "/fr/welcome",
  });
  assert.equal(page.kind, "page");
  assert.deepEqual(page.layout, { settings: { title: "Bienvenue" } });
  assert.equal(page.translationComplete, true);
  assert.equal(refills, 0);
});

test("a delayed translation read cannot refill the cache over a newer publication", { timeout: processTimeoutMs }, async t => {
  const { actor, cache, translation } = await fixture(t);
  const key = "cms.layout.site.concurrent";
  await translation.submit("site", key, { caption: "Source" });
  await translation.put({ key, locale: "fr", value: { caption: "Ancien" }, origin: "translated" });
  await cache.delete("translation:record:fr:" + key);

  const reader = actor("slow-refill");
  await reader.paused;
  await actor("publish").result;
  reader.resume();
  await reader.result;
  assert.deepEqual(await actor("read-translation").result, { caption: "Nouveau" });
});

for (const kind of ["asset", "layout"] as const) {
  test(`a saved ${kind} edit supersedes an AI result before the new source is synchronized`, async t => {
    const { database, cache, site } = await fixture(t);
    const jobs: TranslationTranslateKeyPayload[] = [];
    const queue = { async enqueue(input: { job: { key: string }; payload: TranslationTranslateKeyPayload }) {
      if (input.job.key === "translation.translate-key") jobs.push(input.payload);
    } } as never;
    const translation = createTranslationService({ database, cache, queue });
    const catalog = async () => ({
      layout: { settings: [{ id: "title", type: "text", locale: true }], messages: {} }, templates: [], sections: [],
    });
    let key: string;
    let saveRevision: () => Promise<unknown>;
    if (kind === "asset") {
      const assets = createCmsAssetService(database, {} as Storage, cache);
      const remote = (await assets.listSources(site.id)).find(source => source.key === "remote-url")!;
      const image = await assets.createExtension(remote.id, {
        type: "image", resourceId: "https://example.com/edited.png", alt: "Old caption",
      });
      key = "cms.storage." + image.extensionId;
      saveRevision = () => assets.updateExtension(image.extensionId, { expectedRevision: image.revision, alt: "New caption" });
    } else {
      const themes = createCmsThemeService(database);
      const layout = await themes.createInitial(site.id, "Layout");
      key = layoutDetailBase(site.id, layout.id);
      const old = await themes.update(layout.id, {
        expectedRevision: layout.revision, contentJson: '{"settings":{"title":"Old title"}}',
      });
      saveRevision = () => themes.update(layout.id, {
        expectedRevision: old.revision, contentJson: '{"settings":{"title":"New title"}}',
      });
    }
    const translated = (text: string): JsonValue => kind === "asset" ? { alt: text } : { settings: { title: text } };
    const result = (text: string) => ({
      text: "{}", json: translated(text), model: "test", finishReason: "stop" as const, steps: [], usage: {},
    });
    const worker = { database, cache, queue, translation };
    await reconcileCmsTranslationSources(database, translation, catalog);
    const old = jobs.find(job => job.key === key && job.locale === "fr");
    assert.ok(old);
    let invoked = false;
    await runTranslateKey({ ...worker, ai: { async run() {
      invoked = true;
      await saveRevision();
      return result("Ancienne légende");
    } } }, old);
    assert.ok(invoked);
    assert.equal((await translation.readSource(key))?.version, old.version);
    assert.equal((await readCmsTranslationStates(database, [key])).get(key)?.state, "pending");
    assert.equal(await translation.get(key, "fr"), undefined);

    await reconcileCmsTranslationSources(database, translation, catalog);
    const current = jobs.find(job => job.key === key && job.locale === "fr" && job.version > old.version);
    assert.ok(current);
    await runTranslateKey({ ...worker, ai: { async run() { return result("Nouvelle légende"); } } }, current);
    assert.deepEqual((await translation.get(key, "fr"))?.value, translated("Nouvelle légende"));
  });
}

test("public routes that need no translations do not open the translation capability", async t => {
  const { database, cache, site, translation } = await fixture(t);
  const themes = createCmsThemeService(database);
  const layout = await themes.createInitial(site.id, "Layout");
  await themes.ensureInstance({ themeId: layout.id, instanceKey: "page", name: "Page" });
  const module = await createCmsModuleService(database).create(site.id, { key: "page", name: "Pages", type: "page", routePrefix: "" });
  await installEntityFixture(database, module.id, { key: "page" });
  await createCmsEntryService(database).create(module.id, { status: "active", page: { routeKey: "/welcome", templateKey: "page" } });

  let opens = 0;
  let available = true;
  const read = async (path: string) => (await getPublicPage({
    app: {
      platform: { mode: "production" },
      configuration: {},
      secrets: {},
      async database() { return database; },
      async cache() { return cache; },
      async translation() {
        opens += 1;
        if (!available) throw new Error("Translation unavailable");
        return translation;
      },
      async geo() { return { async resolve() { return {}; } }; },
    },
    parse: () => ({ host: "local.example", path }),
    json: (data: unknown) => ({ data }),
  } as unknown as RequestContext)).data as PublicPagePayload;
  assert.equal((await read("/welcome")).kind, "page");
  assert.equal((await read("/robots.txt")).kind, "robots");
  assert.equal((await read("/en/welcome")).kind, "redirect");
  assert.equal(opens, 0);
  assert.equal((await read("/fr/welcome")).kind, "page");
  assert.equal(opens, 1);
  available = false;
  assert.equal((await read("/fr/welcome")).kind, "page");
  assert.equal(opens, 1);
  await cache.put(documentGenerationKey, crypto.randomUUID());
  assert.equal((await read("/fr/welcome")).kind, "page");
  assert.equal(opens, 2);
});

test("copying an asset does not turn an expired same-version translation into a current one", async t => {
  const { database, cache, site, translation } = await fixture(t);
  const assets = createCmsAssetService(database, {} as Storage, cache);
  const remote = (await assets.listSources(site.id)).find(source => source.key === "remote-url")!;
  const asset = await assets.createExtension(remote.id, {
    type: "image", resourceId: "https://example.com/original.png", alt: "Old caption",
  });
  const key = "cms.storage." + asset.extensionId;
  const catalog = async () => { throw new Error("Unexpected theme catalog read"); };
  await reconcileCmsTranslationSources(database, translation, catalog);
  const old = await readTranslationSource(database, key);
  assert.ok(old);

  await translation.clear({ key });
  await assets.updateExtension(asset.extensionId, { expectedRevision: asset.revision, alt: "New caption" });
  await reconcileCmsTranslationSources(database, translation, catalog);
  const current = await readTranslationSource(database, key);
  assert.ok(current);
  assert.equal(current.version, old.version);
  assert.notEqual(current.checksum, old.checksum);
  await translation.put({
    key, locale: "fr", value: { alt: "Ancien" }, origin: "translated", sourceVersion: old.version, sourceChecksum: old.checksum,
  });
  await translation.put({ key, locale: "de", value: { alt: "Neu" }, origin: "translated" });

  const copy = await assets.createExtension(remote.id, {
    type: "image", resourceId: "https://example.com/copy.png", alt: "New caption", copyTranslationFromExtensionId: asset.extensionId,
  });
  await reconcileCmsTranslationSources(database, translation, catalog);
  const copyKey = "cms.storage." + copy.extensionId;
  assert.deepEqual((await translation.readSource(copyKey))?.source, { alt: "New caption" });
  assert.equal(await translation.get(copyKey, "fr"), undefined);
  assert.deepEqual((await translation.get(copyKey, "de"))?.value, { alt: "Neu" });
});

test("copying an entry does not turn an expired same-version translation into a current one", async t => {
  const { database, site, translation } = await fixture(t);
  const module = await createCmsModuleService(database).create(site.id, { key: "article", name: "Articles", type: "model" });
  await installEntityFixture(database, module.id, { key: "article", entryProperties: [{ key: "title", type: "text", locale: true }] });
  const entries = createCmsEntryService(database, { translation });
  const entry = await entries.create(module.id, {});
  const key = ownerTranslationKey("siteModuleEntry", entry.id);
  const initial = await saveFixedEntryValues(database, { entryId: entry.id, expectedRevision: entry.revision, values: { title: "Old title" } });
  await reconcileEntityTranslations(database, translation);
  const old = await readTranslationSource(database, key);
  assert.ok(old);

  const cleared = await saveFixedEntryValues(database, { entryId: entry.id, expectedRevision: initial.revision, values: { title: null } });
  await reconcileEntityTranslations(database, translation);
  assert.equal(await readTranslationSource(database, key), undefined);
  await saveFixedEntryValues(database, { entryId: entry.id, expectedRevision: cleared.revision, values: { title: "New title" } });
  await reconcileEntityTranslations(database, translation);
  const current = await readTranslationSource(database, key);
  assert.ok(current);
  assert.equal(current.version, old.version);
  assert.notEqual(current.checksum, old.checksum);
  await translation.put({
    key, locale: "fr", value: { title: "Ancien" }, origin: "translated", sourceVersion: old.version, sourceChecksum: old.checksum,
  });
  await translation.put({ key, locale: "de", value: { title: "Neu" }, origin: "translated" });

  const copy = await entries.copy(entry.id, {});
  const copyKey = ownerTranslationKey("siteModuleEntry", copy.id);
  assert.deepEqual((await translation.readSource(copyKey))?.source, { title: "New title" });
  assert.equal(await translation.get(copyKey, "fr"), undefined);
  assert.deepEqual((await translation.get(copyKey, "de"))?.value, { title: "Neu" });
});

for (const scope of ["entry", "module"] as const) {
  test(`rebuilding a CMS ${scope} index ignores an expired translation with the same source version`, async t => {
    const { database, site, translation } = await fixture(t);
    const module = await createCmsModuleService(database).create(site.id, { key: "article", name: "Articles", type: "model" });
    await installEntityFixture(database, module.id, {
      key: "article",
      entryProperties: [{ key: "title", type: "text", locale: true }],
      moduleProperties: [{ key: "hero", type: "object", locale: true, fields: [
        { key: "caption", type: "text", locale: true },
        { key: "article", type: "module", reference: "article" },
      ] }],
    });
    const entries = createCmsEntryService(database);
    const entry = await entries.create(module.id, {});
    const ownerId = scope === "entry" ? entry.id : module.id;
    const key = ownerTranslationKey(scope === "entry" ? "siteModuleEntry" : "siteModule", ownerId);
    const save = (expectedRevision: number, text: string | null) => scope === "entry"
      ? saveFixedEntryValues(database, { entryId: entry.id, expectedRevision, values: { title: text } })
      : saveFixedModuleValues(database, { moduleId: module.id, expectedRevision, values: {
        hero: text === null ? null : { caption: text, article: { reference: "module.article", id: entry.id } },
      } });
    const synchronize = () => scope === "entry"
      ? reconcileEntityTranslations(database, translation)
      : reconcileFixedTranslations(database, translation);
    const before = await save(scope === "entry" ? entry.revision : module.revision, "Old title");
    await synchronize();
    const original = await readTranslationSource(database, key);
    assert.ok(original);

    const cleared = await save(before.revision, null);
    await synchronize();
    assert.equal(await readTranslationSource(database, key), undefined);
    await save(cleared.revision, "New title");
    await synchronize();
    const current = await readTranslationSource(database, key);
    assert.ok(current);
    assert.equal(current.version, original.version);
    assert.notEqual(current.checksum, original.checksum);

    const published = (text: string): JsonValue => scope === "entry" ? { title: text } : { hero: { caption: text } };
    const stale = await translation.put({
      key, locale: "fr", origin: "translated", value: published("Ancien"),
      sourceVersion: original.version, sourceChecksum: original.checksum,
    });
    await applyCmsTranslationRecord(database, translation, { key, locale: "fr", revision: stale.revision });
    const index = () => scope === "entry"
      ? database.prepare("select search_text from cms_index_search where owner_id=? and locale='fr'").bind(ownerId).first()
      : database.prepare("select resource_id from cms_index_references where owner_type='siteModule' and owner_id=? and locale='fr'").bind(ownerId).first();
    assert.equal(await index(), null);

    const valid = await translation.put({ key, locale: "fr", origin: "translated", value: published("Nouveau") });
    await applyCmsTranslationRecord(database, translation, { key, locale: "fr", revision: valid.revision });
    assert.deepEqual(await index(), scope === "entry" ? { search_text: "nouveau" } : { resource_id: entry.id });
  });
}

for (const action of ["clear caption", "delete"] as const) {
  test(`a cold asset read cannot refill obsolete public data after a ${action} save`, { timeout: processTimeoutMs }, async t => {
    const { actor, database, cache, site, translation } = await fixture(t);
    const assets = createCmsAssetService(database, {} as Storage, cache);
    const remote = (await assets.listSources(site.id)).find(source => source.key === "remote-url")!;
    const image = await assets.createExtension(remote.id, {
      type: "image", resourceId: "https://example.com/image.png", alt: "Old caption",
    });
    const themes = createCmsThemeService(database);
    const layout = await themes.createInitial(site.id, "Layout");
    await themes.ensureInstance({ themeId: layout.id, instanceKey: "page", name: "Page" });
    const module = await createCmsModuleService(database).create(site.id, { key: "page", name: "Pages", type: "page", routePrefix: "" });
    await installEntityFixture(database, module.id, { key: "page" });
    const entry = await createCmsEntryService(database).create(module.id, {
      status: "active", page: { routeKey: "/asset-ref", templateKey: "page" },
    });
    await themes.updatePageDocument({
      pageId: entry.page!.id, entryId: entry.id, expectedRevision: entry.revision,
      contentJson: JSON.stringify({ image: { reference: "asset.image", id: image.extensionId } }),
      translationJson: "{}",
    });
    await reconcileCmsTranslationSources(database, translation, async () => ({
      layout: { settings: [], messages: {} }, templates: [], sections: [],
    }));
    await translation.put({
      key: "cms.storage." + image.extensionId, locale: "fr", origin: "translated", value: { alt: "Ancien" },
    });

    const old = actor("slow-asset-refill", image.extensionId);
    await old.paused;
    const save = action === "delete" ? deleteAssetExtension : updateAssetExtension;
    await save({
      app: {
        configuration: {},
        async database() { return database; },
        async cache() { return cache; },
        async storage() { return {}; },
      },
      parse: () => ({ extensionId: image.extensionId, expectedRevision: image.revision, alt: null }),
      json: (data: unknown) => ({ data }),
    } as unknown as RequestContext);
    old.resume();
    await old.result;

    const page = await createPublicPageService(database, cache, translation).get({ host: "local.example", path: "/fr/asset-ref" });
    assert.equal(page.kind, "page");
    const asset = page.refs.asset?.image?.[0] as { alt: string } | undefined;
    if (action === "delete") assert.equal(asset, undefined);
    else assert.equal(asset?.alt, "");
  });
}
