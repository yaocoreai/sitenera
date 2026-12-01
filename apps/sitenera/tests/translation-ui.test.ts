import { testDouble } from "./test-double.ts";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { createSqliteDatabase, loadSqliteConstructor } from "@platform/database/sqlite.ts";
import { AIAgentDisabledError, AINotConfiguredError, AIProviderDisabledError } from "@service/common/ai/errors.ts";
import type { AI } from "@service/common/ai/contracts.ts";
import type { DatabaseStatement } from "@platform/capability/contracts.ts";
import type { TranslationRecord } from "@service/common/translation/contracts.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import { translationAgent } from "@service/common/translation/agent.ts";
import { createTranslationService } from "@service/common/translation/service.ts";
import { json, type RequestContext } from "@service/common/route/controller.ts";
import { runTranslateKey } from "@service/common/translation/run.ts";
import type { TranslationTranslateKeyPayload } from "@service/common/translation/jobs.ts";
import { translationSettings } from "@service/common/translation/settings.ts";
import { claimTranslationWork, countTranslationModelInFlight } from "@service/common/translation/work.ts";
import { translationTables } from "@service/common/translation/tables.ts";
import {
  assertTranslationAvailable,
  uiTranslationErrorMessage,
} from "@service/common/translation/ui.ts";
import {
  admitUiTexts,
  ensureUiGroupLocale,
  sceneGroupKey,
  collectUiTexts,
  readAdminCatalog,
  submitAdminScenes,
  translateAdminUi,
  uiKey,
} from "@service/common/translation/controller.ts";
import { overlayUiMessage } from "@admin/common/i18n/ui-message.ts";
import { createHash } from "node:crypto";
import { installManifest } from "@admin/common/i18n/manifest.ts";
import { applyScenes, setActiveLocale } from "@admin/common/i18n/store.ts";
import { setLocale } from "@admin/common/i18n/locale.ts";
import { presentNavigation } from "@admin/common/shell/localize.ts";
import { collectThemeSettingTexts, uiPath } from "@admin/features/cms/theme/data/setting-text.ts";

function catalog(agent: Readonly<{ enabled: boolean; configured: boolean }>): Pick<AI, "describe"> {
  type Catalog = Awaited<ReturnType<AI["describe"]>>;
  return {
    async describe() {
      return testDouble<Catalog>({
        agents: [testDouble<Catalog["agents"][number]>({ key: translationAgent, ...agent, provider: "default" })],
        providers: [testDouble<Catalog["providers"][number]>({ key: "default", enabled: true })],
      });
    },
  };
}

function stubCache() {
  return {
    async get() { return null; }, async put() {}, async delete() {},
    async getMany(keys: readonly string[]) { return keys.map(() => null); }, async list() { return []; },
  };
}

async function openUiDatabase() {
  const directory = await mkdtemp(join(tmpdir(), "sitenera-ui-batch-"));
  const database = createSqliteDatabase(join(directory, "default.sqlite"), await loadSqliteConstructor());
  database.execute(renderSqlSchema(translationTables));
  return {
    database: Object.assign(database, { names: [], db: () => database }),
    async close() {
      database.close();
      await rm(directory, { recursive: true, force: true });
    },
  };
}

function memory() {
  const rows = new Map<string, string>();
  const record = (key: string, locale: string, value: string): TranslationRecord => ({
    key,
    locale,
    value,
    revision: 1,
    sourceChecksum: null,
    sourceVersion: null,
    origin: "translated",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  });
  return {
    rows,
    async getMany(keys: readonly string[], locale: string) {
      return keys.map((key) => {
        const value = rows.get(`${locale}\0${key}`);
        return value === undefined ? undefined : record(key, locale, value);
      });
    },
    async put(input: { key: string; locale: string; value: unknown }) {
      rows.set(`${input.locale}\0${input.key}`, String(input.value));
      return record(input.key, input.locale, String(input.value));
    },
  };
}

describe("translation ui", () => {
  it("skips the source locale without calling the model", async () => {
    const store = memory();
    const found = await collectUiTexts(store, { locale: "en", texts: ["Page background"] });
    assert.deepEqual(found.translations, {});
    assert.deepEqual(found.missing, []);
  });

  it("reads cached UI text without calling the model", async () => {
    const store = memory();
    await store.put({ key: await uiKey("Page background"), locale: "zh", value: "\u9875\u9762\u80cc\u666f" });
    const found = await collectUiTexts(store, { locale: "zh", texts: ["Page background", "Body color"] });
    assert.equal(found.locale, "zh");
    assert.deepEqual(found.translations, { "Page background": "\u9875\u9762\u80cc\u666f" });
    assert.deepEqual(found.missing, ["Body color"]);
  });

  it("reports translation AI failures with catalog sentences", () => {
    assert.equal(uiTranslationErrorMessage(new AIAgentDisabledError(translationAgent)), "Translation AI is disabled");
    assert.equal(uiTranslationErrorMessage(new AIProviderDisabledError("default")), "Translation AI provider is disabled");
    assert.equal(uiTranslationErrorMessage(new AINotConfiguredError("other")), "Translation AI is not configured");
  });

  it("rejects UI translation before calling the model when AI is off or not configured", async () => {
    await assert.rejects(
      () => assertTranslationAvailable(catalog({ enabled: false, configured: true })),
      (error: unknown) => error instanceof AIAgentDisabledError,
    );
    await assert.rejects(
      () => assertTranslationAvailable(catalog({ enabled: true, configured: false })),
      (error: unknown) => error instanceof AINotConfiguredError,
    );
  });

  it("queues a work row for each missing text and returns them all as pending", async () => {
    const { database, close } = await openUiDatabase();
    const messages: unknown[] = [];
    const queue = { async enqueue(input: unknown) { messages.push(input); } };
    const cache = stubCache();
    const translation = createTranslationService({ database, cache, queue: queue as never });
    try {
      const missing = ["Page background", "Body color", "Footer text"];
      const keys = await Promise.all(missing.map(uiKey));
      const first = await admitUiTexts(database, translation, "zh", missing, keys);
      assert.equal(messages.length >= missing.length, true);
      assert.deepEqual(first.pending, missing);
      messages.length = 0;
      const second = await admitUiTexts(database, translation, "zh", missing, keys);
      assert.equal(messages.length, 0);
      assert.deepEqual(second.pending, missing);
      const work = await database.prepare("select count(*) as n from translation_work where group_key = 'admin-ui-dynamic' and locale = 'zh'").first<{ n: number }>();
      assert.equal(Number(work?.n), missing.length);
    } finally {
      await close();
    }
  });

  it("returns dynamic labels that finish during admission or a follow read", async () => {
    const { database, close } = await openUiDatabase();
    const cache = stubCache();
    const text = "Page background";
    let completeImmediately = true;
    let queued: TranslationTranslateKeyPayload | undefined;
    const ai: Pick<AI, "run"> = {
      async run() { return testDouble<Awaited<ReturnType<AI["run"]>>>({ json: "\u9875\u9762\u80cc\u666f" }); },
    };
    const queue = testDouble<Parameters<typeof runTranslateKey>[0]["queue"]>({
      async enqueue(input) {
        if (input.job.key === "translation.translate-key") {
          queued = input.payload as TranslationTranslateKeyPayload;
          if (completeImmediately) await runTranslateKey({ database, cache, queue, translation, ai }, queued);
        }
        return testDouble<Awaited<ReturnType<Parameters<typeof runTranslateKey>[0]["queue"]["enqueue"]>>>({ status: "dispatched" });
      },
    });
    const translation = createTranslationService({ database, cache, queue });
    const body = { locale: "zh", texts: [text] };
    const ctx = testDouble<RequestContext>({
      body,
      app: testDouble<RequestContext["app"]>({
        database: async () => database,
        translation: async () => translation,
        ai: async () => testDouble<AI>(catalog({ enabled: true, configured: true })),
      }),
      parse: (() => body) as RequestContext["parse"],
      json,
    });
    try {
      const result = (await translateAdminUi(ctx)).data;
      assert.equal((await translation.get(await uiKey(text), "zh"))?.value, "\u9875\u9762\u80cc\u666f");
      assert.deepEqual(result, { translations: { [text]: "\u9875\u9762\u80cc\u666f" }, pending: [] });

      completeImmediately = false;
      const another = "Content background";
      const anotherKey = await uiKey(another);
      await admitUiTexts(database, translation, "zh", [another], [anotherKey]);
      assert.ok(queued);
      const payload = queued;
      assert.equal(payload.key, anotherKey);
      const readDatabase = {
        names: database.names,
        db: database.db,
        prepare(query: string): DatabaseStatement {
          const statement = database.prepare(query);
          if (!/\bfrom\s+"?translation_records\b/i.test(query)) return statement;
          return {
            ...statement,
            bind(...values) {
              const bound = statement.bind(...values);
              return {
                ...bound,
                async all<T>() {
                  const snapshot = await bound.all<T>();
                  await runTranslateKey({ database, cache, queue, translation, ai }, payload);
                  return snapshot;
                },
              };
            },
          };
        },
        batch: database.batch.bind(database),
      };
      const follow = { locale: "zh", texts: [another], follow: true };
      const followCtx = testDouble<RequestContext>({
        body: follow,
        app: testDouble<RequestContext["app"]>({ database: async () => readDatabase, translation: async () => translation }),
        parse: (() => follow) as RequestContext["parse"],
        json,
      });
      assert.deepEqual((await translateAdminUi(followCtx)).data, { translations: { [another]: "\u9875\u9762\u80cc\u666f" }, pending: [] });
    } finally {
      await close();
    }
  });

  it("registers each missing text exactly once when several polls request the same texts concurrently", async () => {
    const { database, close } = await openUiDatabase();
    const messages: unknown[] = [];
    const queue = { async enqueue(input: unknown) { messages.push(input); } };
    const cache = stubCache();
    const translation = createTranslationService({ database, cache, queue: queue as never });
    try {
      const texts = ["Save", "Reset"];
      const keys = await Promise.all(texts.map(uiKey));
      await Promise.all(Array.from({ length: 6 }, () => admitUiTexts(database, translation, "ja", texts, keys)));
      const work = await database.prepare("select count(*) as n from translation_work where group_key = 'admin-ui-dynamic' and locale = 'ja'").first<{ n: number }>();
      assert.equal(Number(work?.n), 2);
    } finally {
      await close();
    }
  });

  it("does not queue UI text while catalog translation fills the window", async () => {
    const { database, close } = await openUiDatabase();
    const messages: unknown[] = [];
    const queue = { async enqueue(input: { payload: unknown }) { messages.push(input.payload); } };
    const cache = stubCache();
    const translation = createTranslationService({ database, cache, queue: queue as never });
    try {
      await translation.setGroupLocales({ groupKey: "site.catalog", sourceLocale: "en", locales: ["zh"] });
      for (let index = 0; index < translationSettings().inFlightLimit; index += 1) {
        await translation.submit("site.catalog", `test.ui.cap.${index}`, "Catalog title", undefined, { targetLocale: "zh" });
      }
      const published = messages.length;
      const texts = ["Page background", "Body color"];
      const keys = await Promise.all(texts.map(uiKey));
      const { pending } = await admitUiTexts(database, translation, "zh", texts, keys);
      assert.deepEqual(pending, texts);
      assert.equal(messages.length, published);
    } finally {
      await close();
    }
  });

  it("dispatches new Admin scene revisions when obsolete queued revisions filled the window", async () => {
    const { database, close } = await openUiDatabase();
    const cache = stubCache();
    const payloads: TranslationTranslateKeyPayload[] = [];
    const queue = testDouble<Parameters<typeof runTranslateKey>[0]["queue"]>({
      async enqueue(input) {
        if (input.job.key === "translation.translate-key") payloads.push(input.payload as TranslationTranslateKeyPayload);
        return testDouble<Awaited<ReturnType<Parameters<typeof runTranslateKey>[0]["queue"]["enqueue"]>>>({ status: "dispatched" });
      },
    });
    const translation = createTranslationService({ database, cache, queue });
    const keys = Array.from({ length: translationSettings().inFlightLimit }, (_, index) => `admin-ui.revision-${index}`);
    try {
      await ensureUiGroupLocale(database, "zh", sceneGroupKey);
      await ensureUiGroupLocale(database, "ja", sceneGroupKey);
      for (const key of keys) {
        await translation.submit(sceneGroupKey, key, { "0123456789ab": "Old title" }, undefined, { targetLocale: "zh" });
      }
      assert.deepEqual(payloads.map(({ key, locale, version }) => ({ key, locale, version })),
        keys.map((key) => ({ key, locale: "zh", version: 1 })));

      for (const key of keys) {
        await translation.submit(sceneGroupKey, key, { "ba9876543210": "New title" }, undefined, { targetLocale: "ja" });
      }
      assert.deepEqual(payloads.slice(keys.length).map(({ key, locale, version }) => ({ key, locale, version })),
        keys.map((key) => ({ key, locale: "ja", version: 2 })));
      for (const obsolete of payloads.slice(0, keys.length)) {
        assert.equal(await claimTranslationWork(database, obsolete), false);
      }
      assert.equal(await claimTranslationWork(database, payloads[keys.length]!), true);
      assert.equal(await countTranslationModelInFlight(database, new Date().toISOString()), keys.length);
    } finally {
      await close();
    }
  });

  it("stops sending batches after an Admin scene source changes during a model call", async () => {
    const { database, close } = await openUiDatabase();
    const cache = stubCache();
    const key = "admin-ui.changing-scene";
    const payloads: TranslationTranslateKeyPayload[] = [];
    const queue = testDouble<Parameters<typeof runTranslateKey>[0]["queue"]>({
      async enqueue(input) {
        if (input.job.key === "translation.translate-key") payloads.push(input.payload as TranslationTranslateKeyPayload);
        return testDouble<Awaited<ReturnType<Parameters<typeof runTranslateKey>[0]["queue"]["enqueue"]>>>({ status: "dispatched" });
      },
    });
    const translation = createTranslationService({ database, cache, queue });
    const source = Object.fromEntries(Array.from({ length: 25 }, (_, index) =>
      [createHash("sha256").update(`Title ${index}`).digest("hex").slice(0, 12), `Title ${index}`]));
    let modelCalls = 0;
    let dispatchedWhileRunning = false;
    let catalogState: string | undefined;
    const ai: Pick<AI, "run"> = {
      async run() {
        if (++modelCalls === 1) {
          const updated = { ba9876543210: "New title" };
          const context = "Admin scene";
          await translation.submit(sceneGroupKey, key, updated, undefined, { targetLocale: "ja", context });
          await translation.submit(sceneGroupKey, key, updated, undefined, { targetLocale: "zh", context });
          dispatchedWhileRunning = payloads.some((payload) => payload.locale === "zh" && payload.version === 2);
          const checksum = createHash("sha256").update(JSON.stringify(updated)).digest("hex");
          const body = { locale: "zh", scenes: [{ key, checksum, context }] };
          const ctx = testDouble<RequestContext>({
            body,
            app: testDouble<RequestContext["app"]>({ database: async () => database }),
            parse: (() => body) as RequestContext["parse"],
            json,
          });
          catalogState = (await readAdminCatalog(ctx)).data.states[key];
        }
        return testDouble<Awaited<ReturnType<AI["run"]>>>({ json: {} });
      },
    };
    try {
      await ensureUiGroupLocale(database, "zh", sceneGroupKey);
      await ensureUiGroupLocale(database, "ja", sceneGroupKey);
      await translation.submit(sceneGroupKey, key, source, undefined, { targetLocale: "zh" });
      await runTranslateKey({ database, cache, queue, translation, ai }, payloads[0]!);
      assert.equal(dispatchedWhileRunning, false);
      assert.equal(catalogState, "queued");
      assert.equal(modelCalls, 1);
      assert.equal(await translation.get(key, "zh"), undefined);
      assert.ok(payloads.some((payload) => payload.locale === "zh" && payload.version === 2));
    } finally {
      await close();
    }
  });

  it("does not return texts as pending when their work has failed", async () => {
    const { database, close } = await openUiDatabase();
    const messages: unknown[] = [];
    const queue = { async enqueue(input: unknown) { messages.push(input); } };
    const cache = stubCache();
    const translation = createTranslationService({ database, cache, queue: queue as never });
    try {
      const missing = ["Page background", "Body color"];
      const keys = await Promise.all(missing.map(uiKey));
      await admitUiTexts(database, translation, "zh", missing, keys);
      const now = new Date().toISOString();
      await database.prepare(
        "update translation_work set state = 'failed', lease_until = null, updated_at = ? where group_key = 'admin-ui-dynamic' and locale = 'zh'",
      ).bind(now).run();
      messages.length = 0;
      const blocked = await admitUiTexts(database, translation, "zh", missing, keys);
      assert.deepEqual(blocked.pending, []);
      assert.equal(messages.length, 0);
    } finally {
      await close();
    }
  });

  it("queues one translation per scene and requeues only when a scene source changes", async () => {
    const { database, close } = await openUiDatabase();
    const messages: unknown[] = [];
    const queue = { async enqueue(input: unknown) { messages.push(input); } };
    const translation = createTranslationService({ database, cache: stubCache(), queue: queue as never });
    try {
      await ensureUiGroupLocale(database, "zh", sceneGroupKey);
      const scene = { "0123456789ab": "Dashboard", "ba9876543210": "Hello {name}" };
      await translation.submit(sceneGroupKey, "admin-ui.dashboard", scene, undefined, { context: "dashboard overview" });
      assert.equal(messages.length > 0, true);
      const source = await database.prepare("select group_key, source_locale from translation_sources where key = ?").bind("admin-ui.dashboard").first<{ group_key: string; source_locale: string }>();
      assert.equal(source?.group_key, sceneGroupKey);
      assert.equal(source?.source_locale, "en");
      const work = await database.prepare("select count(*) as n from translation_work where group_key = ? and locale = 'zh'").bind(sceneGroupKey).first<{ n: number }>();
      assert.equal(Number(work?.n), 1);
      messages.length = 0;
      await translation.submit(sceneGroupKey, "admin-ui.dashboard", scene, undefined, { context: "dashboard overview" });
      assert.equal(messages.length, 0);
      await translation.submit(sceneGroupKey, "admin-ui.dashboard", { ...scene, "ba9876543210": "Hi {name}" }, undefined, { context: "dashboard overview" });
      assert.equal(messages.length > 0, true);
    } finally {
      await close();
    }
  });

  it("publishes valid scene messages before retrying and sends only compact IDs for unresolved messages", async () => {
    const { database, close } = await openUiDatabase();
    const key = "admin-ui.dashboard";
    const locale = "zh";
    const cache = stubCache();
    const published: TranslationTranslateKeyPayload[] = [];
    const queue = testDouble<Parameters<typeof runTranslateKey>[0]["queue"]>({
      async enqueue(input) {
        if (input.job.key === "translation.translate-key") published.push(input.payload as TranslationTranslateKeyPayload);
        return testDouble<Awaited<ReturnType<Parameters<typeof runTranslateKey>[0]["queue"]["enqueue"]>>>({ status: "dispatched" });
      },
    });
    const translation = createTranslationService({ database, cache, queue });
    const prompts: unknown[] = [];
    const responses: Record<string, string>[] = [{ "0": "\u4eea\u8868\u76d8", "1": "\u4f60\u597d" }, { "0": "\u4f60\u597d {{literal1}}" }];
    const ai: Pick<AI, "run"> = {
      async run(input) {
        prompts.push(JSON.parse(input.prompt!).value);
        return testDouble<Awaited<ReturnType<AI["run"]>>>({ json: responses.shift() });
      },
    };
    const source = { "0123456789ab": "Dashboard", "ba9876543210": "Hello {name}" };
    const checksum = createHash("sha256").update(JSON.stringify(source)).digest("hex");
    const context = "Dashboard";
    const catalog = async (stamp?: string) => {
      const body = { locale, scenes: [{ key, checksum, context, stamp }] };
      const ctx = testDouble<RequestContext>({
        body,
        app: testDouble<RequestContext["app"]>({ database: async () => database }),
        parse: (() => body) as RequestContext["parse"],
        json,
      });
      return (await readAdminCatalog(ctx)).data;
    };
    try {
      await ensureUiGroupLocale(database, locale, sceneGroupKey);
      await translation.submit(sceneGroupKey, key, source, undefined, { context });
      assert.equal(published.length, 1);
      await runTranslateKey({ database, cache, queue, translation, ai }, published[0]!);
      const partial = await catalog();
      assert.deepEqual(partial.updates[key]!.texts, { "0123456789ab": "\u4eea\u8868\u76d8" });
      assert.equal(partial.states[key], "retry_wait");
      assert.deepEqual((await catalog(partial.updates[key]!.stamp)).updates, {});
      const existing = await translation.get(key, locale);
      const edited = await translation.put({
        key, locale, origin: "translated", expectedRevision: existing!.revision,
        value: { "0123456789ab": "\u4eba\u5de5\u4fee\u8ba2" },
      });
      assert.equal(edited.origin, "copied");
      await translation.retry({ key, locale });
      assert.equal(published.length, 2);
      await runTranslateKey({ database, cache, queue, translation, ai }, published[1]!);
      const completed = await catalog(partial.updates[key]!.stamp);
      assert.deepEqual(completed.updates[key]!.texts, { "0123456789ab": "\u4eba\u5de5\u4fee\u8ba2", "ba9876543210": "\u4f60\u597d {name}" });
      assert.equal(completed.states[key], undefined);
      assert.deepEqual(prompts, [{ "0": "Dashboard", "1": "Hello {{literal1}}" }, { "0": "Hello {{literal1}}" }]);
      const record = await translation.get(key, locale);
      assert.equal(record?.origin, "translated");
      assert.equal(await translation.delete(key, locale, record!.revision), true);
      assert.deepEqual((await catalog(completed.updates[key]!.stamp)).updates, { [key]: null });
    } finally {
      await close();
    }
  });

  it("dispatches existing dynamic text immediately for a newly requested language", async () => {
    const { database, close } = await openUiDatabase();
    const messages: unknown[] = [];
    const queue = { async enqueue(input: unknown) { messages.push(input); } };
    const translation = createTranslationService({ database, cache: stubCache(), queue: queue as never });
    try {
      const texts = ["Page background"];
      const keys = await Promise.all(texts.map(uiKey));
      assert.deepEqual((await admitUiTexts(database, translation, "zh", texts, keys)).pending, texts);
      assert.deepEqual((await admitUiTexts(database, translation, "ja", texts, keys)).pending, texts);
      assert.equal(messages.length, 2);
    } finally {
      await close();
    }
  });

  it("admits only requested Admin scenes and labels when a language is selected", async () => {
    const { database, close } = await openUiDatabase();
    const cache = stubCache();
    const requested: TranslationTranslateKeyPayload[] = [];
    const queue = testDouble<Parameters<typeof runTranslateKey>[0]["queue"]>({
      async enqueue(input) {
        if (input.job.key === "translation.translate-key") requested.push(input.payload as TranslationTranslateKeyPayload);
        return testDouble<Awaited<ReturnType<Parameters<typeof runTranslateKey>[0]["queue"]["enqueue"]>>>({ status: "dispatched" });
      },
    });
    const translation = createTranslationService({ database, cache, queue });
    const retired = "admin-ui.retired";
    const active = "admin-ui.current";
    const retiredLabel = "Retired theme label";
    const label = "Current theme label";
    const retiredLabelKey = await uiKey(retiredLabel);
    const labelKey = await uiKey(label);
    const submit = (locale: string, key: string) => {
      const body = { locale, scenes: [{ key, context: "files", texts: { "0123456789ab": "Dashboard" } }] };
      return submitAdminScenes(testDouble<RequestContext>({
        body,
        app: testDouble<RequestContext["app"]>({
          ai: async () => testDouble<AI>(catalog({ enabled: true, configured: true })),
          database: async () => database,
          translation: async () => translation,
        }),
        parse: (() => body) as RequestContext["parse"],
        json,
      }));
    };
    try {
      await submit("fr", retired);
      await admitUiTexts(database, translation, "fr", [retiredLabel], [retiredLabelKey]);
      await submit("ja", active);
      await admitUiTexts(database, translation, "ja", [label], [labelKey]);
      await translation.retry({ all: true });
      assert.deepEqual(requested.map(({ key, locale }) => [key, locale]), [
        [retired, "fr"], [retiredLabelKey, "fr"], [active, "ja"], [labelKey, "ja"],
      ]);
      assert.deepEqual((await translation.readSource(retired))?.locales.map(({ locale }) => locale), ["fr"]);
      assert.deepEqual((await translation.readSource(retiredLabelKey))?.locales.map(({ locale }) => locale), ["fr"]);
      const progress = await translation.progress();
      assert.equal(progress.groups.find(({ groupKey }) => groupKey === sceneGroupKey)?.targets, 2);
      const sources = await translation.listSources({ groupKey: sceneGroupKey, page: 1, pageSize: 10 });
      assert.deepEqual(sources.items.map(({ key, targets }) => [key, targets]), [[active, 1], [retired, 1]]);
      await database.prepare("update translation_work set state = 'failed' where key = ? and locale = ?").bind(active, "ja").run();
      await translation.retry({ all: true });
      assert.deepEqual(requested.slice(4).map(({ key, locale }) => [key, locale]), [[active, "ja"]]);
    } finally {
      await close();
    }
  });

  it("registers the latest submitted scene without retaining removed messages", async () => {
    const { database, close } = await openUiDatabase();
    const cache = stubCache();
    const published: TranslationTranslateKeyPayload[] = [];
    const queue = testDouble<Parameters<typeof runTranslateKey>[0]["queue"]>({
      async enqueue(input) {
        if (input.job.key === "translation.translate-key") published.push(input.payload as TranslationTranslateKeyPayload);
        return testDouble<Awaited<ReturnType<Parameters<typeof runTranslateKey>[0]["queue"]["enqueue"]>>>({ status: "dispatched" });
      },
    });
    const translation = createTranslationService({ database, cache, queue });
    const key = "admin-ui.files";
    const newMessage = { "fedcba987654": "Kept heading" };
    const oldMessage = { "0123456789ab": "Removed heading", ...newMessage };
    const checksum = createHash("sha256").update(JSON.stringify(newMessage)).digest("hex");
    const submit = (texts: Record<string, string>) => {
      const body = { locale: "zh", scenes: [{ key, context: "files", texts }] };
      return submitAdminScenes(testDouble<RequestContext>({
        body,
        app: testDouble<RequestContext["app"]>({
          ai: async () => testDouble<AI>(catalog({ enabled: true, configured: true })),
          database: async () => database,
          translation: async () => translation,
        }),
        parse: (() => body) as RequestContext["parse"],
        json,
      }));
    };
    const readCatalog = async () => {
      const body = { locale: "zh", scenes: [{ key, checksum, context: "files" }] };
      return (await readAdminCatalog(testDouble<RequestContext>({
        body,
        app: testDouble<RequestContext["app"]>({ database: async () => database }),
        parse: (() => body) as RequestContext["parse"],
        json,
      }))).data;
    };
    try {
      await submit(oldMessage);
      await translation.put({ key, locale: "zh", origin: "translated", value: { "0123456789ab": "\u5220\u9664", "fedcba987654": "\u4fdd\u7559" } });
      const previous = await readCatalog();
      assert.equal(previous.updates[key]?.texts["fedcba987654"], "\u4fdd\u7559");
      assert.deepEqual(previous.changedSources, [key]);
      await submit(newMessage);
      await submit(newMessage);
      const source = await translation.readSource(key);
      assert.deepEqual(source?.source, newMessage);
      assert.equal(source?.version, 2);
      assert.deepEqual((await readCatalog()).changedSources, []);
      const work = published.at(-1);
      assert.equal(work?.version, 2);
      let modelCalls = 0;
      const ai = testDouble<Pick<AI, "run">>({ async run() { modelCalls++; throw new Error("The remaining message is already translated"); } });
      await runTranslateKey({ database, cache, queue, translation, ai }, work!);
      assert.equal(modelCalls, 0);
      assert.deepEqual((await translation.get(key, "zh"))?.value, { "fedcba987654": "\u4fdd\u7559" });
    } finally {
      await close();
    }
  });

  it("registers changed context without invalidating existing translations", async () => {
    const { database, close } = await openUiDatabase();
    const cache = stubCache();
    const queued: TranslationTranslateKeyPayload[] = [];
    const queue = testDouble<Parameters<typeof runTranslateKey>[0]["queue"]>({
      async enqueue(input) {
        if (input.job.key === "translation.translate-key") queued.push(input.payload as TranslationTranslateKeyPayload);
        return testDouble<Awaited<ReturnType<Parameters<typeof runTranslateKey>[0]["queue"]["enqueue"]>>>({ status: "dispatched" });
      },
    });
    const translation = createTranslationService({ database, cache, queue });
    const key = "admin-ui.action";
    const value = { "0123456789ab": "Open" };
    const checksum = createHash("sha256").update(JSON.stringify(value)).digest("hex");
    const context = "Open a saved document";
    const readCatalog = async () => {
      const body = { locale: "zh", scenes: [{ key, checksum, context }] };
      return (await readAdminCatalog(testDouble<RequestContext>({
        body,
        app: testDouble<RequestContext["app"]>({ database: async () => database }),
        parse: (() => body) as RequestContext["parse"],
        json,
      }))).data;
    };
    try {
      await ensureUiGroupLocale(database, "zh", sceneGroupKey);
      await translation.submit(sceneGroupKey, key, value, undefined, { context: "Open a connection", targetLocale: "zh" });
      const saved = await translation.put({ key, locale: "zh", origin: "translated", value: { "0123456789ab": "\u6253\u5f00" } });
      assert.deepEqual((await readCatalog()).changedSources, [key]);
      await translation.submit(sceneGroupKey, key, value, undefined, { context, targetLocale: "zh" });
      assert.equal((await translation.readSource(key))?.context, context);
      assert.deepEqual((await readCatalog()).changedSources, []);
      assert.equal((await translation.get(key, "zh"))?.revision, saved.revision);
      assert.equal(queued.length, 1);
      await ensureUiGroupLocale(database, "ja", sceneGroupKey);
      await translation.submit(sceneGroupKey, key, value, undefined, { context, targetLocale: "ja" });
      let prompt: { context?: string } | undefined;
      const ai: Pick<AI, "run"> = {
        async run(input) {
          prompt = JSON.parse(input.prompt!);
          return testDouble<Awaited<ReturnType<AI["run"]>>>({ json: { "0": "\u958b\u304f" } });
        },
      };
      await runTranslateKey({ database, cache, queue, translation, ai }, queued.at(-1)!);
      assert.equal(prompt?.context, context);
    } finally {
      await close();
    }
  });

  it("queues the missing messages when an operator shortens a completed Admin translation", async () => {
    const { database, close } = await openUiDatabase();
    const queue = { async enqueue() {} };
    const translation = createTranslationService({ database, cache: stubCache(), queue: queue as never });
    const key = "admin-ui.manually-edited";
    const locale = "zh";
    try {
      await ensureUiGroupLocale(database, locale, sceneGroupKey);
      await translation.submit(sceneGroupKey, key, { "0123456789ab": "Dashboard", "ba9876543210": "Hello" });
      const complete = await translation.put({ key, locale, origin: "translated", value: { "0123456789ab": "\u4eea\u8868\u76d8", "ba9876543210": "\u4f60\u597d" } });
      await database.prepare("delete from translation_work where key = ?").bind(key).run();
      await translation.put({ key, locale, origin: "translated", expectedRevision: complete.revision, value: { "0123456789ab": "\u6982\u89c8" } });
      const work = await database.prepare("select state from translation_work where key = ? and locale = ?").bind(key, locale).first<{ state: string }>();
      assert.equal(work?.state, "queued");
    } finally {
      await close();
    }
  });

  it("returns a translated property label that matches an object prototype key", async () => {
    const translation = memory();
    const key = await uiKey("__proto__");
    await translation.put({ key, locale: "zh", value: "\u539f\u578b" });
    const found = await collectUiTexts(translation, { locale: "zh", texts: ["__proto__"] });
    assert.equal(Object.hasOwn(found.translations, "__proto__"), true);
    assert.equal(found.translations["__proto__"], "\u539f\u578b");
  });

  it("uses a stable key for the same source text", async () => {
    const key = await uiKey("Page background");
    assert.equal(key, await uiKey("Page background"));
    assert.equal(key.startsWith("admin.ui."), true);
    assert.notEqual(key, await uiKey("Body color"));
  });
});

describe("theme setting text", () => {
  it("collects display copy from the setting payload and skips stored values", () => {
    const texts = collectThemeSettingTexts({
      package: {
        key: "sample",
        name: "Sample",
        version: "1",
        description: "English site",
        install: { name: "Admin", account: "admin", password: "secret" },
      },
      viewport: { previews: [{ key: "desktop", label: "Desktop", width: 1600, height: 900 }] },
      layout: {
        label: "Sample",
        settings: [
          { type: "color", id: "colors.background", label: "Page background", description: "Behind the page", default: "#ffffff" },
          { type: "select", id: "fonts.body", label: "Body font", options: [{ label: "Sans serif", value: "sans" }, { label: "Sans serif", value: "serif" }] },
          { type: "paragraph", content: "Preview copy" },
          { type: "object", id: "group", label: "Group", fields: [{ type: "text", id: "brandName", label: "Brand name", description: "Behind the page" }] },
          { type: "text", id: "brandName", label: "Brand name", default: "Kept value" },
        ],
        messages: [{ type: "message", id: "consent.acceptAll", label: "Accept all", default: "Accept everything" }],
        slots: [{ key: "header", label: "Header", groups: ["site-header"] }],
      },
      templates: [{ key: "plan-a", label: "Plan A", slots: [{ key: "page.main", label: "Main" }, { key: "page.top", label: "Header" }] }],
      templateSeeds: [{ key: "plan-a", instanceKey: "plan-a.page", label: "Page" }],
      sections: [{
        key: "hero",
        label: "Hero",
        groups: ["content"],
        settings: [{ type: "table", id: "hours", label: "Hours", columns: ["Day", "Day", { label: "When" }] }],
      }],
      modules: [{
        key: "product",
        name: "Product",
        entryProperties: [{ key: "detail", label: "Detail", items: { fields: [{ key: "label", label: "Label" }] } }],
      }],
      site: { properties: [{ key: "title", label: "Site title" }] },
    });
    assert.deepEqual(texts, [
      "Sample",
      "English site",
      "Desktop",
      "Page background",
      "Behind the page",
      "Body font",
      "Sans serif",
      "Preview copy",
      "Group",
      "Brand name",
      "Accept all",
      "Header",
      "Plan A",
      "Main",
      "Page",
      "Hero",
      "Hours",
      "Day",
      "When",
      "Product",
      "Detail",
      "Label",
      "Site title",
    ]);
  });

  it("translates each segment of a binding path", () => {
    assert.equal(uiPath((value) => value === "Header" ? "\u9875\u7709" : value, "Header / item-1"), "\u9875\u7709 / item-1");
  });
});

describe("ui message overlay", () => {
  const surface = {
    sources: new Set(["Page background", "Page"]),
    translations: new Map([["Page background", "\u9875\u9762\u80cc\u666f"], ["Page", "\u9875"]]),
  };

  it("keeps the English field label inside a catalog sentence until a translation exists", () => {
    assert.equal(overlayUiMessage("Page background \u4e3a\u5fc5\u586b", { sources: surface.sources, translations: new Map() }), "Page background \u4e3a\u5fc5\u586b");
  });

  it("replaces the longer field label inside a validation sentence", () => {
    assert.equal(overlayUiMessage("Page background \u4e3a\u5fc5\u586b", surface), "\u9875\u9762\u80cc\u666f \u4e3a\u5fc5\u586b");
  });
});

it("does not translate a substring of an inserted or still-pending field label", () => {
  const sources = new Set(["Background Color", "Color"]);
  const translations = new Map([["Background Color", "Color de fondo"], ["Color", "Tono"]]);
  assert.equal(overlayUiMessage("Background Color is required", { sources, translations }), "Color de fondo is required");
  translations.delete("Background Color");
  assert.equal(overlayUiMessage("Background Color is required", { sources, translations }), "Background Color is required");
});

describe("theme navigation labels", () => {
  const hash = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 12);
  const navigationTexts = ["Content", "Pages", "Page", "{name} entries"];
  const navigationTranslations = { Content: "\u5185\u5bb9", Pages: "\u9875\u9762", Page: "\u9875\u9762", "{name} entries": "{name} \u6761\u76ee" };
  installManifest({
    "admin-ui.navigation-test": {
      context: "test",
      texts: Object.fromEntries(navigationTexts.map((text) => [hash(text), text])),
    },
  });
  applyScenes("zh", {
    "admin-ui.navigation-test": {
      stamp: "1",
      texts: Object.fromEntries(Object.entries(navigationTranslations).map(([text, value]) => [hash(text), value])),
    },
  });
  Object.defineProperty(globalThis, "document", { configurable: true, value: { documentElement: { lang: "en" } } });
  setLocale("zh");
  setActiveLocale("zh");
  const sections = [{
    type: "section" as const,
    key: "content",
    label: "Content",
    children: [{
      type: "group" as const,
      key: "pages",
      label: "Pages",
      children: [{
        type: "menu" as const,
        key: "page",
        label: "Page",
        href: "/cms/modules/page/entries",
        routeLabel: { id: "{name} entries", values: { name: "Page" } },
      }],
    }],
  }];

  it("keeps a theme source in English until its UI translation arrives", () => {
    const menus = presentNavigation("zh", (value) => value === "Page" ? "Page" : undefined, sections);
    const group = menus[0]?.children[0];
    assert.equal(group?.type, "group");
    if (group?.type !== "group") return;
    assert.equal(group.label, "\u9875\u9762");
    assert.equal(group.children[0]?.label, "Page");
    assert.equal(group.children[0]?.routeLabel, "Page \u6761\u76ee");
  });

  it("replaces the theme source in the menu and the route label", () => {
    const menus = presentNavigation("zh", (value) => value === "Page" ? "\u7f51\u9875" : undefined, sections);
    const group = menus[0]?.children[0];
    assert.equal(group?.type, "group");
    if (group?.type !== "group") return;
    assert.equal(group.children[0]?.label, "\u7f51\u9875");
    assert.equal(group.children[0]?.routeLabel, "\u7f51\u9875 \u6761\u76ee");
  });

  it("uses the translated text when the label is not a theme source", () => {
    const menus = presentNavigation("zh", () => undefined, sections);
    const group = menus[0]?.children[0];
    assert.equal(group?.type, "group");
    if (group?.type !== "group") return;
    assert.equal(group.children[0]?.label, "\u9875\u9762");
    assert.equal(menus[0]?.label, "\u5185\u5bb9");
  });

  it("keeps a literal module label and leaves that name inside the route label", () => {
    const literal = [{
      ...sections[0]!,
      children: [{
        ...sections[0]!.children[0]!,
        children: [{ ...sections[0]!.children[0]!.children[0]!, literalLabel: true }],
      }],
    }];
    const menus = presentNavigation("zh", (value) => value === "Page" ? "\u7f51\u9875" : undefined, literal);
    const group = menus[0]?.children[0];
    assert.equal(group?.type, "group");
    if (group?.type !== "group") return;
    assert.equal(group.label, "\u9875\u9762");
    assert.equal(group.children[0]?.label, "Page");
    assert.equal(group.children[0]?.routeLabel, "Page \u6761\u76ee");
  });
});
