import { translationTables } from "@service/common/translation/tables.ts";
import { matchesQueryPrefix } from "./query-shape.ts";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { createConnection } from "mysql2/promise";
import { openCache } from "@platform/cache/standalone.ts";
import type { MemoryQueueRuntime } from "@platform/queue/memory.ts";
import { parseBackgroundTransportEnvelope } from "@platform/queue/transport.ts";
import { documentGenerationKey, translationLocaleGenerationKey } from "@platform/http/cache-control.ts";
import { requestQueryMemo, withQueryMemo } from "@platform/service/query-memo.ts";
import { readRenderTranslations } from "@service/features/cms/field/render-translations.ts";
import { translateSqliteSubsetSqlForMysql } from "@platform/database/mysql-subset-sql.ts";
import { DatabaseConstraintError } from "@platform/database/error.ts";
import { createSqliteDatabase, loadSqliteConstructor } from "@platform/database/sqlite.ts";
import { createServiceGateway } from "@sitenera/service/gateway.ts";
import { createServiceAppContext } from "@sitenera/service/scope.ts";
import { createWorkersFetchHandler } from "@sitenera/service/workers-entry.ts";
import { appMiddlewares, appScopeMiddlewares } from "@service/app/middlewares.ts";
import { appRouteModules } from "@service/app/route-modules.ts";
import { defineServiceApplication } from "@service/common/app/application.ts";
import { openServiceRuntime } from "@service/common/app/entry.ts";
import { openBackgroundRuntime } from "@service/common/queue/open.ts";
import { ServiceFailure } from "@platform/http/failure.ts";
import { issueAccess, openSession } from "@service/common/auth/issue.ts";
import type { Database, DatabaseStatement } from "@platform/capability/contracts.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import { registerTranslationRecordsChanged } from "@service/common/translation/follow-up.ts";
import { createTranslation } from "@service/common/translation/capability.ts";
import type { Queue } from "@service/common/queue/model/contracts.ts";
import {
  captureCmsTranslationRelease,
  createTranslationReleaseGeneration,
  createTranslationService,
  enableCmsTranslationPublication,
  runTranslationMaintenance,
  TranslationConflictError,
  TranslationValidationError,
} from "@service/common/translation/service.ts";
import { rememberSourceHead, translationSourceCacheKey } from "@service/common/translation/source-cache.ts";
import { claimTranslationWork, countTranslationModelInFlight, failTranslationWork, fillTranslationSlots, rebaseSourceLocale, renewTranslationWork } from "@service/common/translation/work.ts";
import { translationSettings } from "@service/common/translation/settings.ts";
import { translationValidator } from "@service/common/translation/validator.ts";
import { adminRealm } from "@service/features/admin/realm.ts";
import { translationLocaleLabel } from "../../admin/src/api/modules/translation-locale-label.ts";
import { applicationDatabaseSchema } from "../../../database/schema.ts";
import { startLocalS3 } from "./local-s3.ts";
import { withD1ParameterLimit } from "./d1-limit-helper.ts";

const adminApplication = defineServiceApplication({
  modules: appRouteModules,
  middleware: appMiddlewares,
  scopes: appScopeMiddlewares,
});
const rootKey = "0123456789abcdef0123456789abcdef";

describe("translation", () => {
  it("renders retained CMS releases with sparse revisions and withdrawal markers", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-translation-release-"));
    const database = createSqliteDatabase(join(directory, "default.sqlite"), await loadSqliteConstructor());
    try {
      database.execute(renderSqlSchema(applicationDatabaseSchema));
      const { translation } = await openTranslation(directory, database);
      const group = "site.test-release";
      const page = "cms.layout.release-layout";
      const added = "cms.layout.added-layout";
      const other = "survey.keep-live";
      await translation.setGroupLocales({ groupKey: group, sourceLocale: "en", locales: ["ja"] });
      await translation.submit(group, page, "Page", [{ locale: "ja", value: "Old layout" }]);
      await translation.submit(group, other, "Survey", [{ locale: "ja", value: "Old survey" }]);
      const capture = async () => {
        const token = createTranslationReleaseGeneration();
        await captureCmsTranslationRelease(database, "ja", token);
        return token;
      };
      const render = async (generation: string) => {
        const memo = requestQueryMemo({})!;
        memo.translationGenerations = new Map([["ja", generation]]);
        const rows = await withQueryMemo(memo, () => translation.getManyForRender!([page, added, other], "ja"));
        return rows.map(row => row?.translation?.record?.value ?? row?.intent?.state ?? null);
      };
      const initial = createTranslationReleaseGeneration();
      assert.deepEqual(await Promise.all([
        captureCmsTranslationRelease(database, "ja", initial),
        captureCmsTranslationRelease(database, "ja", initial),
      ]), [1, 1]);
      await translation.put({ key: page, locale: "ja", value: "New layout" });
      await translation.put({ key: other, locale: "ja", value: "New survey" });
      await translation.submit(group, added, "Added", [{ locale: "ja", value: "Added layout" }]);
      assert.equal(await captureCmsTranslationRelease(database, "ja", initial), 1);
      const second = await capture();
      const fresh = await translation.get(page, "ja");
      assert.equal(await translation.delete(page, "ja", fresh!.revision), true);
      const withdrawn = await capture();
      const recreated = await translation.put({ key: page, locale: "ja", value: "Recreated layout" });
      assert.equal(recreated.revision, 1);
      const newest = await capture();
      assert.deepEqual(await render(initial), ["Old layout", null, "New survey"]);
      assert.deepEqual(await render(second), ["New layout", "Added layout", "New survey"]);
      assert.deepEqual(await render(withdrawn), ["empty", "Added layout", "New survey"]);
      assert.deepEqual(await render(newest), ["Recreated layout", "Added layout", "New survey"]);
      const missing = await render(createTranslationReleaseGeneration());
      assert.ok(!missing.includes("Recreated layout") && !missing.includes("Added layout"));
      assert.equal((await database.prepare("select count(*) as total from translation_release_records").first<{ total: number }>())?.total, 5);
    } finally {
      database.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("loads publication handlers on translation writes and keeps reads independent of the queue", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-translation-read-"));
    const database = createSqliteDatabase(join(directory, "default.sqlite"), await loadSqliteConstructor());
    let unsubscribe: (() => void) | undefined;
    try {
      database.execute(renderSqlSchema(applicationDatabaseSchema));
      const { cache, translation: setup } = await openTranslation(directory, database);
      const groupKey = "site.lazy-queue";
      await setup.setGroupLocales({ groupKey, sourceLocale: "en", locales: ["ja"] });
      await setup.submit(groupKey, "site.lazy-queue.published", "Published", [{ locale: "ja", value: "公開済み" }]);
      let opened = 0;
      const queued: string[] = [];
      const notified: string[] = [];
      const translation = await createTranslation({
        async cache() { return cache; },
        async database() { return database; },
        async queue() {
          opened += 1;
          unsubscribe ??= registerTranslationRecordsChanged(async (source, _cache, records) => {
            if (source === database) notified.push(...records.map(record => record.key));
          });
          return {
            async enqueue(input: { job: { key: string } }) { queued.push(input.job.key); },
          } as unknown as Queue;
        },
      } as unknown as Parameters<typeof createTranslation>[0]);
      const [translated] = await translation.getManyWithSource(["site.lazy-queue.published"], "ja", { requireRecord: true, repairCache: false });
      assert.equal(translated?.record?.value, "公開済み");
      assert.equal(opened, 0);
      await translation.put({ key: "site.lazy-queue.manual", locale: "ja", value: "翻訳" });
      assert.deepEqual(notified.sort(), ["site.lazy-queue.manual", "site.lazy-queue.published"]);
      await translation.submit(groupKey, "site.lazy-queue.new", "New");
      assert.ok(opened > 0);
      assert.ok(queued.includes("translation.translate-key"));
    } finally {
      unsubscribe?.();
      database.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("queues a durable publication after an enrolled locale is edited and retains its public baseline", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-translation-publication-"));
    const database = createSqliteDatabase(join(directory, "default.sqlite"), await loadSqliteConstructor());
    try {
      database.execute(renderSqlSchema(applicationDatabaseSchema));
      const { cache, translation: setup } = await openTranslation(directory, database);
      const locale = "ja-jp";
      const key = "cms.layout.queued-release";
      const generationKey = translationLocaleGenerationKey(locale);
      const baseline = createTranslationReleaseGeneration();
      await setup.put({ key, locale, value: "Public" });
      await assert.rejects(enableCmsTranslationPublication(database, cache, locale), /baseline/);
      await captureCmsTranslationRelease(database, locale, baseline);
      await cache.put(generationKey, baseline);
      await enableCmsTranslationPublication(database, cache, locale);
      const jobs: { key: string; delivery: string; payload: unknown }[] = [];
      const translation = await createTranslation({
        async cache() { return cache; },
        async database() { return database; },
        async queue() {
          await import("@service/features/cms/background.ts");
          return { async enqueue({ job, payload }) { jobs.push({ key: job.key, delivery: job.delivery, payload }); } } as Queue;
        },
      } as unknown as Parameters<typeof createTranslation>[0]);
      await translation.put({ key, locale, value: "Candidate" });
      assert.equal(await cache.get(generationKey), baseline);
      assert.equal(jobs.length, 1);
      assert.equal(jobs[0]?.key, "cms.translation.publish-release");
      assert.equal(jobs[0]?.delivery, "persistent");
      assert.equal((jobs[0]?.payload as { locale: string }).locale, locale);
    } finally {
      database.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("returns an enrolled Workers save before dispatch and recovers its effect after a queue failure", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-translation-deferred-"));
    const database = createSqliteDatabase(join(directory, "default.sqlite"), await loadSqliteConstructor());
    try {
      database.execute(renderSqlSchema(applicationDatabaseSchema));
      const { cache, translation: setup } = await openTranslation(directory, database);
      const locale = "ja-jp";
      const key = "cms.layout.deferred-release";
      const generationKey = translationLocaleGenerationKey(locale);
      const baseline = createTranslationReleaseGeneration();
      await setup.put({ key, locale, value: "Public" });
      await captureCmsTranslationRelease(database, locale, baseline);
      await cache.put(generationKey, baseline);
      await enableCmsTranslationPublication(database, cache, locale);
      const opening = Promise.withResolvers<void>();
      const translation = await createTranslation({
        async cache() { return cache; },
        async database() { return database; },
        async queue() {
          await opening.promise;
          throw new Error("Queue temporarily unavailable");
        },
      } as unknown as Parameters<typeof createTranslation>[0]);
      const background: Promise<unknown>[] = [];
      const fetch = createWorkersFetchHandler(async () => Response.json(await translation.put({ key, locale, value: "Candidate" })));
      const response = await fetch(new Request("https://example.test/_/admin/translation/update", { method: "PATCH" }), {}, {
        waitUntil(task) { background.push(task); },
      });
      assert.equal((await response.json()).value, "Candidate");
      assert.equal((await translation.get(key, locale))?.value, "Candidate");
      assert.equal(background.length, 1);
      opening.resolve();
      await Promise.all(background);
      const pending = () => database.prepare("select notify_records,claimed_until from translation_effects where key=? and locale=?")
        .bind(key, locale).first<{ notify_records: number; claimed_until: string | null }>();
      assert.deepEqual(await pending(), { notify_records: 1, claimed_until: null });
      const recovered: string[] = [];
      const queue = { async enqueue({ job }: { job: { key: string } }) { recovered.push(job.key); } } as unknown as Queue;
      await import("@service/features/cms/background.ts");
      await runTranslationMaintenance({ database, cache, queue });
      assert.deepEqual(recovered, ["cms.translation.publish-release"]);
      assert.equal(await pending(), null);
      assert.equal(await cache.get(generationKey), baseline);
    } finally {
      database.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("keeps a versioned declaration retired after a delayed replay", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-retired-translation-group-"));
    const database = createSqliteDatabase(join(directory, "default.sqlite"), await loadSqliteConstructor());
    try {
      database.execute(renderSqlSchema(applicationDatabaseSchema));
      const { translation } = await openTranslation(directory, database);
      const groupKey = "site.retired";
      await translation.setGroupLocales({ groupKey, sourceLocale: "en", locales: ["ja"], declarationRevision: 4 });
      await translation.submit(groupKey, "test.retired.group", "Before");
      await translation.clear({ groupKey });
      assert.deepEqual(await translation.setGroupLocales({ groupKey, sourceLocale: "en", locales: ["ja"], declarationRevision: 4 }), { added: [], removed: [] });
      await assert.rejects(translation.submit(groupKey, "test.retired.group", "Old"), /not declared/);
      assert.deepEqual(await translation.setGroupLocales({ groupKey, sourceLocale: "fr", locales: ["de"], declarationRevision: 5 }), { added: ["de"], removed: [] });
      await translation.submit(groupKey, "test.retired.group", "Après");
      await translation.clear({ groupKey, declarationRevision: 4 });
      assert.equal((await translation.readSource("test.retired.group"))?.sourceLocale, "fr");
    } finally {
      database.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("resumes a pending group clear before accepting a newer declaration", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-pending-translation-clear-"));
    const database = createSqliteDatabase(join(directory, "default.sqlite"), await loadSqliteConstructor());
    try {
      database.execute(renderSqlSchema(applicationDatabaseSchema));
      const { cache, translation } = await openTranslation(directory, database);
      const key = "docs.pending";
      const groupKey = "docs";
      const declaration = { groupKey, sourceLocale: "en", locales: ["ja"], declarationRevision: 4 };
      await translation.setGroupLocales(declaration);
      await translation.submit(groupKey, key, "Before", [{ locale: "ja", value: "\u4ee5\u524d" }]);
      const failCleanup: Database = {
        prepare(query) {
          if (matchesQueryPrefix(query, "delete from translation_sources")) throw new Error("Source deletion unavailable");
          return database.prepare(query);
        },
        batch: statements => database.batch(statements),
      };
      const interrupted = createTranslationService({ database: failCleanup, cache });
      await assert.rejects(interrupted.clear({ groupKey, declarationRevision: 4 }), /Source deletion unavailable/);
      assert.ok(await translation.readSource(key));
      assert.deepEqual(await translation.setGroupLocales(declaration), { added: [], removed: [] });
      const next = { ...declaration, declarationRevision: 5 };
      await assert.rejects(translation.setGroupLocales(next), TranslationConflictError);

      await runTranslationMaintenance({ database, cache });
      assert.equal(await translation.readSource(key), undefined);
      assert.equal(await translation.get(key, "ja"), undefined);
      assert.deepEqual(await translation.setGroupLocales(next), { added: ["ja"], removed: [] });
    } finally {
      database.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("clears a translation revised just before its group source is removed", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-translation-clear-record-race-"));
    const database = createSqliteDatabase(join(directory, "default.sqlite"), await loadSqliteConstructor());
    try {
      database.execute(renderSqlSchema(applicationDatabaseSchema));
      const { cache, translation } = await openTranslation(directory, database);
      const key = "docs.race";
      await translation.setGroupLocales({ groupKey: "docs", sourceLocale: "en", locales: ["ja"] });
      await translation.submit("docs", key, "Before", [{ locale: "ja", value: "\u4ee5\u524d" }]);
      let revise = false;
      let revised = false;
      const racing: Database = {
        prepare(query) {
          if (!revised && matchesQueryPrefix(query, "delete from translation_sources")) revise = true;
          return database.prepare(query);
        },
        async batch(statements) {
          if (revise) {
            revise = false;
            revised = true;
            await translation.put({ key, locale: "ja", value: "\u66f4\u65b0", expectedRevision: 1 });
          }
          return database.batch(statements);
        },
      };
      await createTranslationService({ database: racing, cache }).clear({ groupKey: "docs" });
      assert.equal(await translation.readSource(key), undefined);
      assert.equal(await translation.get(key, "ja"), undefined);
    } finally {
      database.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("retries a source-only group clear when its cached source head cannot be removed", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-translation-clear-source-cache-"));
    const database = createSqliteDatabase(join(directory, "default.sqlite"), await loadSqliteConstructor());
    try {
      database.execute(renderSqlSchema(applicationDatabaseSchema));
      const stored = await openCache({ CACHE_DIR: join(directory, "cache") });
      const key = "docs.source-only";
      const cacheKey = await translationSourceCacheKey(key);
      let unavailable = false;
      const cache = {
        ...stored,
        async delete(name: string) {
          if (unavailable && name === cacheKey) throw new Error("Source cache unavailable");
          await stored.delete(name);
        },
      };
      const translation = createTranslationService({ database, cache });
      await translation.setGroupLocales({ groupKey: "docs", sourceLocale: "en", locales: [] });
      await translation.submit("docs", key, "Source");
      assert.ok(await stored.get(cacheKey));
      unavailable = true;
      await assert.rejects(translation.clear({ groupKey: "docs" }), /Source cache unavailable/);
      assert.ok(await translation.readSource(key));
      unavailable = false;
      await runTranslationMaintenance({ database, cache });
      assert.equal(await translation.readSource(key), undefined);
      assert.equal(await stored.get(cacheKey), null);
    } finally {
      database.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("reconciles translations and registers legacy survey sources in independent schedules", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-translation-upgrade-"));
    const database = createSqliteDatabase(join(directory, "default.sqlite"), await loadSqliteConstructor());
    try {
      database.execute(renderSqlSchema(applicationDatabaseSchema));
      const cache = await openCache({ CACHE_DIR: join(directory, "cache") });
      const messages: unknown[] = [];
      const queue = { async enqueue(input: { payload: unknown }) { messages.push(input.payload); } };
      const translation = createTranslationService({ database, cache, queue: queue as never });
      await declareGroup(translation, "site", ["ja"]);
      const { createSurveyDefinitionService } = await import("@service/features/survey/definition-service.ts");
      const surveys = createSurveyDefinitionService(database);
      const form = await surveys.create(undefined, { key: "inquiry", remark: "Site enquiry",
        definition: { fields: [{ key: "message", type: "text", label: "Site-specific enquiry" }] } });
      await surveys.publish(undefined, form.id);
      await database.prepare("delete from survey_publication_pending where survey_id = ?").bind(form.id).run();
      for (const key of ["site.prior", "site.current", "site.stopped", "site.existing"]) {
        await translation.submit("site", key, { title: "Site's own source" });
      }
      await translation.put({ key: "site.existing", locale: "ja", value: { title: "\u624b\u52d5\u3067\u4fdd\u5b58\u3057\u305f\u8a33\u6587" }, origin: "translated" });
      const kept = await translation.get("site.existing", "ja");
      await database.prepare("insert into queue_job_definitions values ('job','translation.translate-key',4,'fixture','{}','active',?)")
        .bind("2025-01-02T00:00:00.000Z").run();
      for (const [key, time, message] of [
        ["site.prior", "2025-01-01", "Translation changed a placeholder, link or technical measurement"],
        ["site.current", "2025-01-03", "Translation result changed the JSON shape"],
        ["site.stopped", "2025-01-01", "Local trial stopped by operator"],
      ]) {
        await database.prepare("update translation_work set state='failed',attempt_count=4,updated_at=?,last_error=? where key=?")
          .bind(time!, message!, key!).run();
      }
      const { handlers: translationHandlers } = await import("@service/common/translation/recovery.ts");
      const { handlers: surveyHandlers } = await import("@service/features/survey/background.ts");
      const capabilities = { database, cache, queue, translation };
      const access = { get: (name: keyof typeof capabilities) => capabilities[name] } as never;
      const run = await translationHandlers.get("schedule:translation.reconcile")!.create(access);
      const runSurvey = await surveyHandlers.get("schedule:survey.translation.reconcile")!.create(access);
      messages.length = 0;
      await run(undefined as never, {} as never);
      const sent = translateMessages(messages).map(m => m.key).sort();
      assert.deepEqual(sent, ["site.prior"]);
      assert.equal(await translation.readSource("survey.copy." + form.id), undefined);
      messages.length = 0;
      await runSurvey(undefined as never, {} as never);
      assert.deepEqual(translateMessages(messages).map(message => message.key), ["survey.copy." + form.id]);
      assert.equal(await workState(database, "site.current", "ja"), "failed");
      assert.equal(await workState(database, "site.stopped", "ja"), "failed");
      assert.deepEqual(await translation.get("site.existing", "ja"), kept);
      assert.deepEqual((await translation.readSource("site.prior"))?.source, { title: "Site's own source" });
      assert.match(JSON.stringify((await translation.readSource("survey.copy." + form.id))?.source), /Site-specific enquiry/);
      messages.length = 0;
      await run(undefined as never, {} as never);
      assert.deepEqual(translateMessages(messages), []);
    } finally {
      database.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("continues registering published forms after an individual failure and retries only the missing source", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-translation-surveys-"));
    const database = createSqliteDatabase(join(directory, "default.sqlite"), await loadSqliteConstructor());
    try {
      database.execute(renderSqlSchema(applicationDatabaseSchema));
      const cache = await openCache({ CACHE_DIR: join(directory, "cache") });
      const translation = createTranslationService({ database, cache });
      await declareGroup(translation, "site", ["ja"]);
      const { createSurveyDefinitionService } = await import("@service/features/survey/definition-service.ts");
      const { reconcileSurveyTranslations } = await import("@service/features/survey/background.ts");
      const forms = createSurveyDefinitionService(database);
      const keys: string[] = [];
      for (const key of ["first", "second"]) {
        const form = await forms.create(undefined, { key, remark: key,
          definition: { fields: [{ key: "name", type: "text", label: "Name" }] } });
        await forms.publish(undefined, form.id);
        keys.push("survey.copy." + form.id);
      }
      keys.sort();
      const failing: typeof translation = { ...translation, async submit(...args) {
        if (args[1] === keys[0]) throw new Error("Fixture submission failed");
        return translation.submit(...args);
      } };
      await assert.rejects(reconcileSurveyTranslations(database, failing, cache), (error: Error) =>
        error.message.includes(keys[0]!) && error.message.includes("Fixture submission failed"));
      assert.equal(await translation.readSource(keys[0]!), undefined);
      const registered = await translation.readSource(keys[1]!);
      assert.ok(registered);
      assert.equal(await reconcileSurveyTranslations(database, translation, cache), 1);
      assert.deepEqual(await translation.readSource(keys[1]!), registered);
      assert.equal(await reconcileSurveyTranslations(database, translation, cache), 0);
    } finally {
      database.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("returns the translation retry result for a full manual retry", async () => {
    const { retryAdminTranslations } = await import("@service/common/translation/controller.ts");
    const result = { dispatched: 1, skipped: 0, failed: 0 };
    const ctx = {
      parse: () => ({ all: true }),
      json: (value: unknown) => value,
      app: {
        ai: async () => ({ describe: async () => ({
          agents: [{ key: "translation.translate", enabled: true, configured: true, provider: "local" }],
          providers: [{ key: "local", enabled: true }],
        }) }),
        translation: async () => ({ retry: async (input: unknown) => {
          assert.deepEqual(input, { all: true });
          return result;
        } }),
      },
    };
    assert.deepEqual(await retryAdminTranslations(ctx as never), result);
  });

  it("rechecks source ownership and newly arrived records before finishing locale retention cleanup", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-locale-retention-"));
    const sqlite = createSqliteDatabase(join(directory, "default.sqlite"), await loadSqliteConstructor());
    try {
      sqlite.execute(renderSqlSchema(applicationDatabaseSchema));
      const { translation } = await openTranslation(directory, sqlite);
      const oldGroup = "site.retired", newGroup = "site.active";
      const moved = "test.translation.moved", late = "test.translation.arrived";
      for (const group of [oldGroup, newGroup]) await declareGroup(translation, group, ["ja"]);
      await translation.submit(oldGroup, moved, "Name", [{ locale: "ja", value: "\u540d\u524d" }]);
      await translation.setGroupLocales({ groupKey: oldGroup, sourceLocale: "en", locales: [] });
      await sqlite.prepare("update translation_group_locales set removed_at=? where group_key=?")
        .bind("2000-01-01T00:00:00.000Z", oldGroup).run();
      const { reconcileTranslationWork } = await import("@service/common/translation/work.ts");
      let interleaved = false;
      const database: Database = {
        prepare: sql => sqlite.prepare(sql),
        async batch(statements) {
          if (!interleaved) {
            interleaved = true;
            await translation.submit(newGroup, moved, "Name");
            await translation.submit(oldGroup, late, "Late", [{ locale: "ja", value: "\u9045\u7740" }]);
          }
          return sqlite.batch(statements);
        },
      };
      const first = await reconcileTranslationWork({ database });
      assert.ok(interleaved);
      assert.deepEqual(first.purged, []);
      const stored = (key: string) => sqlite.prepare("select value_json from translation_records where key=? and locale='ja'").bind(key).first();
      assert.ok(await stored(moved));
      assert.ok(await stored(late));
      const second = await reconcileTranslationWork({ database });
      assert.deepEqual(second.purged.map(record => record.key), [late]);
      assert.equal(await stored(late), null);
      assert.ok(await stored(moved));
      assert.equal(await sqlite.prepare("select 1 from translation_group_locales where group_key=? and locale='ja'").bind(oldGroup).first(), null);
    } finally {
      sqlite.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("preserves a reactivated locale and drains expired translations across bounded scans", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-retention-batch-"));
    const sqlite = createSqliteDatabase(join(directory, "default.sqlite"), await loadSqliteConstructor());
    try {
      sqlite.execute(renderSqlSchema(applicationDatabaseSchema));
      const { translation } = await openTranslation(directory, sqlite);
      const { reconcileTranslationWork } = await import("@service/common/translation/work.ts");
      const { translationSettings } = await import("@service/common/translation/settings.ts");
      const groupKey = "site.restore";
      const limit = translationSettings().scanLimit;
      await declareGroup(translation, groupKey, ["ja"]);
      const records: DatabaseStatement[] = [];
      const now = new Date().toISOString();
      for (let index = 0; index <= limit; index++) {
        const key = "test.retention." + index;
        records.push(sqlite.prepare("insert into translation_sources (key,group_key,source_locale,source_json,checksum,version,updated_at) values (?,?,'en','{}',?,1,?)")
          .bind(key, groupKey, "a".repeat(64), now));
        records.push(sqlite.prepare("insert into translation_records (key,locale,value_json,revision,source_version,origin,created_at,updated_at) values (?,'ja','{}',1,1,'translated',?,?)")
          .bind(key, now, now));
      }
      await sqlite.batch(records);
      async function expire() {
        await translation.setGroupLocales({ groupKey, sourceLocale: "en", locales: [] });
        await sqlite.prepare("update translation_group_locales set removed_at=? where group_key=?")
          .bind("2000-01-01T00:00:00.000Z", groupKey).run();
      }
      await expire();
      let restored = false;
      const database: Database = {
        prepare: sql => sqlite.prepare(sql),
        async batch(statements) {
          if (!restored) {
            restored = true;
            await translation.setGroupLocales({ groupKey, sourceLocale: "en", locales: ["ja"] });
          }
          return sqlite.batch(statements);
        },
      };
      assert.deepEqual((await reconcileTranslationWork({ database })).purged, []);
      assert.ok(restored);
      await expire();
      assert.equal((await reconcileTranslationWork({ database })).purged.length, limit);
      assert.equal((await reconcileTranslationWork({ database })).purged.length, 1);
      assert.equal((await reconcileTranslationWork({ database })).purged.length, 0);
    } finally {
      sqlite.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("keeps a recreated translation readable when an earlier deletion publishes its cache update late", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-translation-recreated-"));
    const sqlite = createSqliteDatabase(join(directory, "default.sqlite"), await loadSqliteConstructor());
    try {
      sqlite.execute(renderSqlSchema(applicationDatabaseSchema));
      const { translation, cache } = await openTranslation(directory, sqlite);
      const key = "test.translation.recreated";
      const first = await translation.put({ key, locale: "ja", value: "\u65e7\u8a33" });
      let recreate = true;
      const delayed = createTranslationService({ cache, database: {
        prepare: sql => sqlite.prepare(sql),
        async batch(statements) {
          const results = await sqlite.batch(statements);
          if (recreate) {
            recreate = false;
            await translation.put({ key, locale: "ja", value: "\u65b0\u8a33" });
          }
          return results;
        },
      } });
      assert.equal(await delayed.delete(key, "ja", first.revision), true);
      assert.equal((await translation.get(key, "ja"))?.value, "\u65b0\u8a33");
    } finally {
      sqlite.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("validates an entire template submission before changing its source or any language", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-translation-copy-validation-"));
    const sqlite = createSqliteDatabase(join(directory, "default.sqlite"), await loadSqliteConstructor());
    try {
      sqlite.execute(renderSqlSchema(applicationDatabaseSchema));
      const { translation } = await openTranslation(directory, sqlite);
      const { registerTranslationTemplate } = await import("@service/common/translation/service.ts");
      const key = "test.copy.template";
      registerTranslationTemplate(key);
      await declareGroup(translation, "site.copy", ["ja", "fr"]);
      await translation.submit("site.copy", key, "Hello {name}", [{ locale: "ja", value: "\u3053\u3093\u306b\u3061\u306f {name}" }]);
      const original = await translation.readSource(key);
      const japanese = await translation.get(key, "ja");
      await assert.rejects(translation.submit("site.copy", key, "Welcome {name}", [
        { locale: "ja", value: "\u3088\u3046\u3053\u305d {name}" }, { locale: "fr", value: "Bienvenue" },
      ]), /placeholder/);
      assert.deepEqual(await translation.readSource(key), original);
      assert.deepEqual(await translation.get(key, "ja"), japanese);
      assert.equal(await translation.get(key, "fr"), undefined);
      const copies = [{ locale: "ja", value: "\u3053\u3093\u306b\u3061\u306f {name}" }, { locale: "fr", value: "Bonjour {name}" }];
      await translation.submit("site.copy", key, "Hello {name}", copies);
      assert.deepEqual(await translation.get(key, "ja"), japanese);
      const french = await translation.get(key, "fr");
      assert.equal(french?.value, "Bonjour {name}");
      await translation.submit("site.copy", key, "Hello {name}", copies);
      assert.deepEqual(await translation.get(key, "fr"), french);
    } finally {
      sqlite.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("rolls back a source and its copies when a database write fails and supports retry", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-translation-copy-rollback-"));
    const sqlite = createSqliteDatabase(join(directory, "default.sqlite"), await loadSqliteConstructor());
    try {
      sqlite.execute(renderSqlSchema(applicationDatabaseSchema));
      const { translation } = await openTranslation(directory, sqlite);
      await declareGroup(translation, "site.rollback", []);
      const key = "test.copy.rollback";
      const copies = [{ locale: "ja", value: "\u65b0\u8a33" }, { locale: "fr", value: "Nouveau" }];
      await translation.submit("site.rollback", key, "Old", [{ locale: "ja", value: "\u65e7\u8a33" }]);
      const before = await translation.readSource(key);
      const japanese = await translation.get(key, "ja");
      const effects = () => sqlite.prepare("select key,locale,revision,removed,updated_at from translation_effects order by key,locale").all();
      const priorEffects = await effects();
      sqlite.execute("create trigger reject_french before insert on translation_records when NEW.locale='fr' begin select raise(abort,'fixture write failed'); end");
      for (const target of [key, key + ".new"]) {
        await assert.rejects(translation.submit("site.rollback", target, "New", copies), /fixture write failed/);
      }
      assert.deepEqual(await translation.readSource(key), before);
      assert.equal(await translation.readSource(key + ".new"), undefined);
      assert.deepEqual(await translation.get(key, "ja"), japanese);
      assert.equal(await translation.get(key, "fr"), undefined);
      assert.equal(await translation.get(key + ".new", "ja"), undefined);
      assert.deepEqual(await effects(), priorEffects);
      sqlite.execute("drop trigger reject_french");
      await translation.submit("site.rollback", key, "New", copies);
      assert.equal((await translation.readSource(key))?.version, 2);
      assert.equal((await translation.get(key, "ja"))?.value, "\u65b0\u8a33");
      assert.equal((await translation.get(key, "fr"))?.sourceVersion, 2);
    } finally {
      sqlite.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("never replaces a newer translation with copies of a superseded source", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-translation-copy-race-"));
    const sqlite = createSqliteDatabase(join(directory, "default.sqlite"), await loadSqliteConstructor());
    try {
      sqlite.execute(renderSqlSchema(applicationDatabaseSchema));
      const { cache, translation } = await openTranslation(directory, sqlite);
      await declareGroup(translation, "site.copy", []);
      const key = "test.copy.concurrent";
      let interleaved = false;
      const delayed = createTranslationService({ cache, database: {
        prepare: sql => sqlite.prepare(sql),
        async batch(statements) {
          if (!interleaved) {
            interleaved = true;
            await translation.submit("site.copy", key, "Current", [{ locale: "ja", value: "\u65b0\u8a33" }]);
          }
          return sqlite.batch(statements);
        },
      } });
      await translation.submit("site.copy", key, "Initial", [{ locale: "ja", value: "\u521d\u8a33" }]);
      await delayed.submit("site.copy", key, "Superseded", [{ locale: "ja", value: "\u65e7\u8a33" }]);
      assert.ok(interleaved);
      assert.equal((await translation.readSource(key))?.source, "Current");
      assert.equal((await translation.get(key, "ja"))?.value, "\u65b0\u8a33");
      await translation.submit("site.copy", key, "Another initial");
      interleaved = false;
      await delayed.submit("site.copy", key, "Current", [{ locale: "ja", value: "\u65e7\u526f\u672c" }]);
      assert.equal((await translation.get(key, "ja"))?.value, "\u65b0\u8a33");
    } finally {
      sqlite.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("reads translation sources and records in bounded batches with stable key order", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-translation-sources-"));
    const sqlite = createSqliteDatabase(join(directory, "default.sqlite"), await loadSqliteConstructor());
    let queries = 0;
    const database = trackDatabase(withD1ParameterLimit(sqlite), () => { queries += 1; });
    const { translation, cache } = await openTranslation(directory, database);
    try {
      sqlite.execute(renderSqlSchema(applicationDatabaseSchema));
      await sqlite.prepare("insert into translation_sources (key,group_key,source_locale,source_json,checksum,version,updated_at) values (?,?,?,?,?,?,?)")
        .bind("cms.entry.200", "site", "en", JSON.stringify({ title: "Widget" }), "x".repeat(64), 3, "now").run();
      await sqlite.prepare("insert into translation_records (key,locale,value_json,revision,source_version,origin,created_at,updated_at) values (?,?,?,?,?,?,?,?)")
        .bind("cms.entry.200", "zh", JSON.stringify({ title: "\u80f6\u5e26" }), 1, 2, "translated", "now", "now").run();
      const keys = Array.from({ length: 205 }, (_, index) => `cms.entry.${index}`);
      const records = await translation.getManyWithSource([...keys, "cms.entry.200"], "ZH");
      assert.equal(queries, 3);
      assert.equal(records[0], undefined);
      assert.equal(records[200]?.source.version, 3);
      assert.equal(records[200]?.record?.sourceVersion, 2);
      assert.deepEqual(records[200]?.record?.value, { title: "\u80f6\u5e26" });
      assert.deepEqual(records[205], records[200]);
      const key = "cms.entry.200";
      const sourceOnly = await translation.getManyWithSource([key], "ja");
      assert.equal(sourceOnly[0]?.source.version, 3);
      assert.equal(sourceOnly[0]?.record, undefined);
      const headKey = await translationSourceCacheKey(key);
      await cache.delete(headKey);
      assert.deepEqual(await translation.getManyWithSource([key], "ja", { requireRecord: true }), [undefined]);
      assert.equal(await cache.get(headKey), null);
      assert.deepEqual(await translation.getManyWithSource([key], "zh", { requireRecord: true }), [records[200]]);
      const render = requestQueryMemo({})!;
      queries = 0;
      await withQueryMemo(render, async () => {
        const [first, second] = await Promise.all([
          readRenderTranslations(translation, [key, keys[0]!], "zh"),
          readRenderTranslations(translation, [keys[1]!, key], "zh"),
        ]);
        assert.deepEqual(first, [records[200], undefined]);
        assert.deepEqual(second, [undefined, records[200]]);
        assert.deepEqual(await readRenderTranslations(translation, [keys[0]!], "zh"), [undefined]);
        assert.equal(queries, 1);
        const fails = { async getManyWithSource(): Promise<never> { throw new Error("temporary failure"); } };
        await assert.rejects(readRenderTranslations(fails, [key], "ja"), /temporary failure/);
        assert.deepEqual(await readRenderTranslations(translation, [key], "ja"), [undefined]);
        assert.equal(queries, 3);
        assert.deepEqual(await readRenderTranslations(translation, [keys[0]!], "ja"), [undefined]);
        assert.equal(queries, 3);
      });
      await translation.put({ key, locale: "ja", value: { title: "\u30a6\u30a3\u30b8\u30a7\u30c3\u30c8" }, sourceVersion: 3 });
      const [published] = await withQueryMemo(requestQueryMemo({})!, () => readRenderTranslations(translation, [key], "ja"));
      assert.deepEqual(published?.record?.value, { title: "\u30a6\u30a3\u30b8\u30a7\u30c3\u30c8" });
    } finally {
      sqlite.close();
      await rm(directory, { recursive: true, force: true });
    }
  });
  it("notifies record subscribers when a manual translation is written or removed", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-translation-pages-"));
    const Sqlite = await loadSqliteConstructor();
    const sqlite = createSqliteDatabase(join(directory, "default.sqlite"), Sqlite);
    const seen: Database[] = [];
    registerTranslationRecordsChanged(async (database) => {
      seen.push(database);
    });
    const { cache } = await openTranslation(directory, sqlite);
    const translation = createTranslationService({ cache, database: sqlite, queue: { async enqueue() {} } as never });
    try {
      await import("@service/features/cms/background.ts");
      sqlite.execute(renderSqlSchema(applicationDatabaseSchema));
      const before = seen.filter((item) => item === sqlite).length;
      const generationKey = translationLocaleGenerationKey("en");
      const previousGeneration = await cache.get(generationKey);
      await translation.put({ key: "cms.page.home", locale: "en", value: { title: "Home" } });
      assert.equal(seen.filter((item) => item === sqlite).length, before + 1);
      const savedGeneration = await cache.get(generationKey);
      assert.notEqual(savedGeneration, previousGeneration);
      const saved = await translation.get("cms.page.home", "en");
      await translation.delete("cms.page.home", "en", saved?.revision ?? 0);
      assert.equal(seen.filter((item) => item === sqlite).length, before + 2);
      assert.notEqual(await cache.get(generationKey), savedGeneration);
      assert.equal(await cache.get(documentGenerationKey), null);
      assert.equal(await cache.get(translationLocaleGenerationKey("fr")), null);
    } finally {
      sqlite.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("retries a failed record notification after accepting a committed translation", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-translation-notification-retry-"));
    const database = createSqliteDatabase(join(directory, "default.sqlite"), await loadSqliteConstructor());
    const cache = await openCache({ CACHE_DIR: join(directory, "cache") });
    const queue = { async enqueue() {} } as never;
    const translation = createTranslationService({ cache, database, queue });
    const key = "test.notification.recovery";
    let attempts = 0;
    registerTranslationRecordsChanged(async (db, _cache, records) => {
      if (db === database && records.some(record => record.key === key) && ++attempts === 1) {
        throw new Error("Business cache unavailable");
      }
    });
    try {
      database.execute(renderSqlSchema(applicationDatabaseSchema));
      const saved = await translation.put({ key, locale: "ja", value: "\u8a33\u6587" });
      assert.equal(saved.revision, 1);
      assert.equal(attempts, 1);
      assert.deepEqual(await database.prepare("select notify_records, claim_id from translation_effects where key = ?")
        .bind(key).first(), { notify_records: 1, claim_id: null });

      const { runTranslationMaintenance } = await import("@service/common/translation/service.ts");
      await runTranslationMaintenance({ database, cache, queue });
      assert.equal(attempts, 2);
      assert.equal(await database.prepare("select key from translation_effects where key = ?").bind(key).first(), null);
    } finally {
      database.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("repairs its own record cache after a committed write or group clear", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-translation-record-cache-recovery-"));
    const database = createSqliteDatabase(join(directory, "default.sqlite"), await loadSqliteConstructor());
    try {
      database.execute(renderSqlSchema(applicationDatabaseSchema));
      const stored = await openCache({ CACHE_DIR: join(directory, "cache") });
      const key = "docs.cached-record";
      const cacheKey = "translation:record:ja:" + key;
      const sourceCacheKey = await translationSourceCacheKey(key);
      let unavailable = false;
      const cache = {
        ...stored,
        async put(name: string, value: string, options?: Parameters<typeof stored.put>[2]) {
          if (unavailable && name === cacheKey) throw new Error("Record cache unavailable");
          await stored.put(name, value, options);
        },
      };
      const queue = { async enqueue() {} } as never;
      const dependencies = { database, cache, queue };
      const translation = createTranslationService(dependencies);
      await translation.setGroupLocales({ groupKey: "docs", sourceLocale: "en", locales: ["ja"], declarationRevision: 1 });
      await translation.submit("docs", key, "Before", [{ locale: "ja", value: "\u65e7\u7248" }]);
      assert.ok(await stored.get(sourceCacheKey));
      unavailable = true;
      assert.equal((await translation.put({ key, locale: "ja", value: "\u65b0\u7248" })).revision, 2);
      assert.equal((await translation.get(key, "ja"))?.value, "\u65e7\u7248");
      const effect = () => database.prepare("select revision, removed, claim_id from translation_effects where key = ?")
        .bind(key).first();
      assert.deepEqual(await effect(), { revision: 2, removed: 0, claim_id: null });
      unavailable = false;
      await runTranslationMaintenance(dependencies);
      assert.equal((await translation.get(key, "ja"))?.value, "\u65b0\u7248");
      assert.equal(await effect(), null);

      unavailable = true;
      await assert.rejects(translation.clear({ groupKey: "docs" }), /Record cache unavailable/);
      assert.equal(await translation.readSource(key), undefined);
      assert.equal((await translation.get(key, "ja"))?.value, "\u65b0\u7248");
      unavailable = false;
      await runTranslationMaintenance(dependencies);
      assert.equal(await translation.get(key, "ja"), undefined);
      assert.equal(await stored.get(sourceCacheKey), null);
      assert.equal(await effect(), null);
    } finally {
      database.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("applies background translations without notifying manual record listeners", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-translation-background-"));
    const Sqlite = await loadSqliteConstructor();
    const sqlite = createSqliteDatabase(join(directory, "default.sqlite"), Sqlite);
    let notified = 0;
    registerTranslationRecordsChanged(async (database) => {
      if (database === sqlite) notified += 1;
    });
    const cache = await openCache({ CACHE_DIR: join(directory, "cache") });
    const translation = createTranslationService({ cache, database: sqlite, queue: { async enqueue() {} } as never });
    const { runTranslateKey } = await import("@service/common/translation/run.ts");
    try {
      sqlite.execute(renderSqlSchema(applicationDatabaseSchema));
      await declareGroup(translation, "site.background", ["zh-CN"]);
      await translation.submit("site.background", "test.translation.background", { title: "Harbor" });
      const before = notified;
      await runTranslateKey({
        database: sqlite,
        cache,
        translation,
        queue: { async enqueue() {} } as never,
        ai: {
          async run() {
            return { text: "{}", json: { title: "\u6e2f\u6e7e" }, model: "gpt", finishReason: "stop", steps: [], usage: {} };
          },
        },
      }, await workPayload(sqlite, "test.translation.background", "zh-cn"));
      assert.equal(notified, before);
      assert.deepEqual((await translation.get("test.translation.background", "zh-cn"))?.value, { title: "\u6e2f\u6e7e" });
    } finally {
      sqlite.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("reads many keys from cache and uses one query for the misses", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-translation-many-"));
    const Sqlite = await loadSqliteConstructor();
    const sqlite = createSqliteDatabase(join(directory, "default.sqlite"), Sqlite);
    let queries = 0;
    const database = trackDatabase(sqlite, () => {
      queries += 1;
    });
    const { translation } = await openTranslation(directory, database);
    try {
      sqlite.execute(renderSqlSchema(applicationDatabaseSchema));
      await translation.put({ key: "test.translation.one", locale: "zh-cn", value: { value: "\u4e00" } });
      await translation.put({ key: "test.translation.two", locale: "zh-cn", value: { value: "\u4e8c" } });
      queries = 0;
      const first = await translation.getMany(["test.translation.one", "test.translation.two", "test.translation.missing"], "zh-cn");
      assert.equal(first[0]?.value && (first[0].value as { value: string }).value, "\u4e00");
      assert.equal(first[2], undefined);
      assert.equal(queries, 1);
      queries = 0;
      const second = await translation.getMany(["test.translation.one", "test.translation.two"], "zh-cn");
      assert.equal(second[1]?.revision, 1);
      assert.equal(queries, 0);
    } finally {
      sqlite.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("bounds cross-worker batch caching and prevents a delayed batch read from refilling an invalidated entry", async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-translation-batch-cache-"));
    const sqlite = createSqliteDatabase(join(directory, "default.sqlite"), await loadSqliteConstructor());
    try {
      sqlite.execute(renderSqlSchema(applicationDatabaseSchema));
      const { translation: writer, cache } = await openTranslation(directory, sqlite);
      const { translation: otherWorker } = await openTranslation(directory, sqlite);
      const key = "test.translation.cache-window";
      await writer.put({ key, locale: "ja", value: "\u6700\u521d" });
      let now = Date.now();
      t.mock.method(Date, "now", () => now);
      assert.equal((await otherWorker.getMany([key], "ja"))[0]?.value, "\u6700\u521d");
      await writer.put({ key, locale: "ja", value: "\u66f4\u65b0" });
      now += 4 * 60_000;
      await otherWorker.getMany([key], "ja");
      now += 61_000;
      assert.equal((await otherWorker.getMany([key], "ja"))[0]?.value, "\u66f4\u65b0");

      const reader = createTranslationService({ cache, database: {
        prepare(query) {
          const statement = sqlite.prepare(query);
          if (!query.includes("where locale = ? collate binary and (")) return statement;
          return { ...statement, bind(...args) {
            const bound = statement.bind(...args);
            return { ...bound, async all<T>() {
              const rows = await bound.all<T>();
              await writer.put({ key, locale: "ja", value: "\u6700\u65b0" });
              return rows;
            } } as DatabaseStatement;
          } } as DatabaseStatement;
        },
        batch: statements => sqlite.batch(statements),
      } });
      assert.equal((await reader.getMany([key], "ja"))[0]?.value, "\u66f4\u65b0");
      assert.equal((await writer.getMany([key], "ja"))[0]?.value, "\u6700\u65b0");
    } finally {
      sqlite.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("returns a cached translation when its source version and checksum still match", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-translation-current-"));
    const Sqlite = await loadSqliteConstructor();
    const sqlite = createSqliteDatabase(join(directory, "default.sqlite"), Sqlite);
    let queries = 0;
    const database = trackDatabase(sqlite, () => { queries += 1; });
    const { translation, cache } = await openTranslation(directory, database);
    try {
      sqlite.execute(renderSqlSchema(applicationDatabaseSchema));
      await declareGroup(translation, "site.cached", ["zh-CN"]);
      await translation.submit("site.cached", "test.translation.cached", { title: "Harbor" }, [
        { locale: "zh-CN", value: { title: "\u6e2f\u6e7e" } },
      ]);
      for (const individual of [true, false]) {
        const batches: number[] = [];
        const reader = createTranslationService({ database, cache: {
          ...cache, readsKeysIndividually: individual,
          getMany(keys) { batches.push(keys.length); return cache.getMany(keys); },
        } });
        const missing = "test.translation.missing";
        const keys = [missing, "test.translation.cached", missing];
        const mixed = await reader.readCachedCurrent(keys, "zh-cn");
        assert.deepEqual(mixed.map(record => record?.value), [undefined, { title: "\u6e2f\u6e7e" }, undefined]);
        assert.deepEqual(batches, individual ? [2, 1] : [4]);
        batches.length = 0;
        assert.deepEqual(await reader.readCachedCurrent([missing], "zh-cn"), [undefined]);
        assert.deepEqual(batches, [individual ? 1 : 2]);
      }
      queries = 0;
      const cached = await translation.readCachedCurrent(["test.translation.cached"], "ZH-cn");
      assert.deepEqual(cached[0]?.value, { title: "\u6e2f\u6e7e" });
      assert.equal(queries, 0);
      await translation.submit("site.cached", "test.translation.cached", { title: "Changed" });
      queries = 0;
      assert.equal((await translation.readCachedCurrent(["test.translation.cached"], "zh-cn"))[0], undefined);
      assert.equal(queries, 0);
      const refreshed = await translation.getManyWithSource(["test.translation.cached"], "zh-cn");
      assert.equal(refreshed[0]?.source.version, 2);
      assert.equal(refreshed[0]?.record?.sourceVersion, 1);
    } finally {
      sqlite.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("keeps a newer source head when an older snapshot is cached later", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-translation-head-"));
    const cache = await openCache({ CACHE_DIR: directory });
    const key = "test.translation.head";
    const newer = "a".repeat(64);
    const older = "b".repeat(64);
    try {
      await rememberSourceHead(cache, key, { version: 2, checksum: newer });
      await rememberSourceHead(cache, key, { version: 1, checksum: older });
      const stored = JSON.parse((await cache.get(await translationSourceCacheKey(key))) ?? "") as { version: number; checksum: string };
      assert.equal(stored.version, 2);
      assert.equal(stored.checksum, newer);
      await rememberSourceHead(cache, key, { version: 3, checksum: older });
      const advanced = JSON.parse((await cache.get(await translationSourceCacheKey(key))) ?? "") as { version: number; checksum: string };
      assert.equal(advanced.version, 3);
      assert.equal(advanced.checksum, older);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("publishes the rebased source head and keeps it ahead of an older snapshot", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-translation-rebase-head-"));
    const Sqlite = await loadSqliteConstructor();
    const sqlite = createSqliteDatabase(join(directory, "default.sqlite"), Sqlite);
    const { cache, translation } = await openTranslation(directory, sqlite);
    const key = "test.translation.rebase";
    try {
      sqlite.execute(renderSqlSchema(applicationDatabaseSchema));
      await declareGroup(translation, "site.rebase", ["zh-CN"]);
      await translation.submit("site.rebase", key, { title: "Harbor" });
      const cacheKey = await translationSourceCacheKey(key);
      const before = JSON.parse((await cache.get(cacheKey)) ?? "") as { version: number; checksum: string };
      await translation.setGroupLocales({ groupKey: "site.rebase", sourceLocale: "zh", locales: ["en"] });
      const rebased = await rebaseSourceLocale(sqlite, {
        key,
        groupKey: "site.rebase",
        sourceLocale: "en",
        version: before.version,
        checksum: before.checksum,
      }, "zh", new Date().toISOString(), cache);
      const stored = JSON.parse((await cache.get(cacheKey)) ?? "") as { version: number; checksum: string };
      assert.equal(rebased.version, before.version + 1);
      const obsolete = await rebaseSourceLocale(sqlite, rebased, "en", new Date().toISOString(), cache);
      assert.equal(obsolete.version, rebased.version);
      assert.equal(obsolete.sourceLocale, "zh");
      assert.equal(stored.version, rebased.version);
      assert.equal(stored.checksum, before.checksum);
      await rememberSourceHead(cache, key, { version: before.version, checksum: "c".repeat(64) });
      const kept = JSON.parse((await cache.get(cacheKey)) ?? "") as { version: number; checksum: string };
      assert.equal(kept.version, rebased.version);
      assert.equal(kept.checksum, before.checksum);
    } finally {
      sqlite.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("stores values by key and locale and keeps deprecated language tags distinct", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-translation-"));
    const Sqlite = await loadSqliteConstructor();
    const sqlite = createSqliteDatabase(join(directory, "default.sqlite"), Sqlite);
    const { translation } = await openTranslation(directory, sqlite);
    try {
      sqlite.execute(renderSqlSchema(applicationDatabaseSchema));
      const empty = await translation.list({ page: 1, pageSize: 10 });
      assert.equal(empty.total, 0);
      assert.equal(empty.pageCount, 0);
      assert.deepEqual(empty.items, []);
      const created = await translation.put({
        key: "cms.site.test.fields",
        locale: "zh-CN",
        value: { title: "\u7ad9\u70b9" },
      });
      assert.equal(created.key, "cms.site.test.fields");
      assert.equal(created.locale, "zh-cn");
      assert.equal(created.revision, 1);
      assert.deepEqual((await translation.get("cms.site.test.fields", "zh-cn"))?.value, { title: "\u7ad9\u70b9" });
      const overwritten = await translation.put({
        key: "cms.site.test.fields",
        locale: "zh-cn",
        value: { title: "\u91cd\u590d" },
      });
      assert.equal(overwritten.revision, 2);
      assert.deepEqual(overwritten.value, { title: "\u91cd\u590d" });
      const updated = await translation.put({
        key: "cms.site.test.fields",
        locale: "zh-cn",
        value: { title: "\u65b0\u7ad9\u70b9" },
        expectedRevision: 2,
      });
      assert.equal(updated.revision, 3);
      assert.equal(updated.createdAt, created.createdAt);
      await assert.rejects(
        () =>
          translation.put({
            key: "cms.site.test.fields",
            locale: "zh-cn",
            value: { title: "\u8fc7\u671f" },
            expectedRevision: 1,
          }),
        (error: unknown) => error instanceof TranslationConflictError,
      );
      assert.equal(await translation.delete("cms.site.test.fields", "zh-cn", 2), false);
      assert.equal(await translation.delete("cms.site.test.fields", "zh-cn", 3), true);
      assert.equal(await translation.get("cms.site.test.fields", "zh-cn"), undefined);
      await assert.rejects(
        () =>
          translation.put({
            key: "cms.site.test.fields",
            locale: "zh-cn",
            value: { title: "\u4e0d\u5b58\u5728" },
            expectedRevision: 1,
          }),
        (error: unknown) => error instanceof TranslationConflictError,
      );

      const hebrew = await translation.put({
        key: "cms.site.test.fields",
        locale: "iw",
        value: { title: "\u05e9\u05dc\u05d5\u05dd" },
      });
      assert.equal(hebrew.locale, "iw");
      assert.equal(await translation.get("cms.site.test.fields", "he"), undefined);
      await assert.rejects(
        () => translation.put({ key: "cms.site.test.fields", locale: "!!!", value: { title: "x" } }),
        (error: unknown) => error instanceof TranslationValidationError,
      );
      await assert.rejects(
        () => translation.put({ key: "cms\nsite", locale: "en", value: { title: "x" } }),
        (error: unknown) => error instanceof TranslationValidationError,
      );
      const now = new Date().toISOString();
      await sqlite
        .prepare(
          "insert into translation_records (key, locale, value_json, revision, created_at, updated_at) values (?, ?, ?, ?, ?, ?)",
        )
        .bind("cms.site.broken", "en", "{", 1, now, now)
        .run();
      await assert.rejects(
        () => translation.get("cms.site.broken", "en"),
        (error: unknown) => error instanceof Error && error.message === "Translation record is invalid",
      );
    } finally {
      sqlite.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("stores one row per key and locale", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-translation-row-"));
    const Sqlite = await loadSqliteConstructor();
    const sqlite = createSqliteDatabase(join(directory, "default.sqlite"), Sqlite);
    const { translation } = await openTranslation(directory, sqlite);
    try {
      sqlite.execute(renderSqlSchema(applicationDatabaseSchema));
      const emoji = "😀";
      const prefix = "a".repeat(999_997 - '{"body":"'.length);
      const boundary = await translation.put({
        key: "cms.site.test.boundary",
        locale: "zh-cn",
        value: { body: `${prefix}${emoji}` },
      });
      assert.equal((boundary.value as { body: string }).body.endsWith(emoji), true);
      const boundaryRows = await sqlite
        .prepare("select value_json from translation_records where key = ?")
        .bind("cms.site.test.boundary")
        .all<{ value_json: string }>();
      assert.equal(boundaryRows.results.length, 1);
      assert.equal(JSON.parse(boundaryRows.results[0]?.value_json ?? "").body.endsWith(emoji), true);
      const body = "\u5b57".repeat(400_000);
      const created = await translation.put({
        key: "cms.site.other.document",
        locale: "en",
        value: { body },
      });
      assert.deepEqual(created.value, { body });
      const rows = await sqlite
        .prepare("select key from translation_records where key = ?")
        .bind("cms.site.other.document")
        .all<{ key: string }>();
      assert.equal(rows.results.length, 1);

      const listed = await translation.list({ keyPrefix: "cms.site.", locale: "zh-cn", page: 1, pageSize: 20 });
      assert.equal(listed.total, 1);
      assert.equal(listed.items[0]?.key, "cms.site.test.boundary");
      const suffixed = await translation.list({ keySuffix: ".document", page: 1, pageSize: 1 });
      assert.equal(suffixed.total, 1);
      assert.deepEqual(suffixed.items[0]?.value, { body });
      const page = await translation.list({
        keyPrefixes: ["cms.site."],
        page: 2,
        pageSize: 1,
      });
      assert.equal(page.total, 2);
      assert.equal(page.pageCount, 2);
      assert.equal(page.items[0]?.key, "cms.site.test.boundary");
      const expanded = await translation.put({
        key: "cms.site.other.document",
        locale: "en",
        value: { body: `${body}x` },
        expectedRevision: 1,
      });
      assert.equal(expanded.revision, 2);
      assert.equal((expanded.value as { body: string }).body.endsWith("x"), true);
      assert.equal((expanded.value as { body: string }).body.length, body.length + 1);
      const replaced = await translation.put({
        key: "cms.site.other.document",
        locale: "en",
        value: { body: "short" },
        expectedRevision: 2,
      });
      assert.equal(replaced.revision, 3);
      assert.deepEqual(replaced.value, { body: "short" });
      const remaining = await sqlite
        .prepare("select count(*) as total from translation_records where key = ?")
        .bind("cms.site.other.document")
        .first<{ total: number }>();
      assert.equal(Number(remaining?.total), 1);
      await sqlite.prepare("delete from translation_effects where key = ?").bind("cms.site.other.document").run();
      assert.equal(await translation.delete("cms.site.other.document", "en", 1), false);
      assert.equal(await sqlite.prepare("select key from translation_effects where key = ?").bind("cms.site.other.document").first(), null);
      const workNow = new Date().toISOString();
      await sqlite.prepare(
        "insert into translation_work (key, locale, group_key, source_version, attempt_id, state, attempt_count, next_attempt_at, updated_at) values (?, 'en', 'site', 1, ?, 'queued', 1, ?, ?)",
      ).bind("cms.site.other.document", "11111111-1111-4111-8111-111111111111", workNow, workNow).run();
      await sqlite.prepare(
        "insert into translation_work (key, locale, group_key, source_version, attempt_id, state, attempt_count, next_attempt_at, updated_at) values (?, 'en', 'site', 1, ?, 'queued', 1, ?, ?)",
      ).bind("cms.site.test.boundary", "22222222-2222-4222-8222-222222222222", workNow, workNow).run();
      assert.equal(await translation.deletePrefix("cms.site.other."), 1);
      assert.equal(await sqlite.prepare("select key from translation_work where key = ?").bind("cms.site.other.document").first(), null);
      assert.equal((await sqlite.prepare("select key from translation_work where key = ?").bind("cms.site.test.boundary").first<{ key: string }>())?.key, "cms.site.test.boundary");
      assert.equal(await translation.get("cms.site.other.document", "en"), undefined);
      assert.equal(await translation.delete("cms.site.test.boundary", "zh-cn", 1), true);
      assert.equal(await translation.get("cms.site.test.boundary", "zh-cn"), undefined);
      const boundaryLeft = await sqlite
        .prepare("select count(*) as total from translation_records where key = ?")
        .bind("cms.site.test.boundary")
        .first<{ total: number }>();
      assert.equal(Number(boundaryLeft?.total), 0);
    } finally {
      sqlite.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("retries translation cleanup after source head and record cache failures", async () => {
    const database = createSqliteDatabase(":memory:", await loadSqliteConstructor());
    database.execute(renderSqlSchema(applicationDatabaseSchema));
    const values = new Map<string, string>();
    const key = "cms.template.retry.document";
    const head = await translationSourceCacheKey(key);
    let rejectHead = false;
    let rejectRecord = false;
    const cache = {
      async get(key: string) { return values.get(key) ?? null; },
      async getMany(keys: readonly string[]) { return keys.map(key => values.get(key) ?? null); },
      async put(key: string, value: string) {
        if (rejectRecord && JSON.parse(value)?.record === null) throw new Error("record cache unavailable");
        values.set(key, value);
      },
      async delete(key: string) {
        if (rejectHead && key === head) throw new Error("source cache unavailable");
        values.delete(key);
      },
      async list() { return [...values.keys()]; },
    };
    const translation = createTranslationService({ database, cache });
    try {
      await translation.setGroupLocales({ groupKey: "site", sourceLocale: "en", locales: ["zh"] });
      await translation.submit("site", key, { text: "Source" });
      assert.ok(values.has(head));
      rejectHead = true;
      await assert.rejects(translation.clear({ prefix: "cms.template.retry." }), /source cache unavailable/);
      rejectHead = false;
      await translation.clear({ prefix: "cms.template.retry." });
      assert.equal(values.has(head), false);
      await translation.submit("site", key, { text: "Source" });
      await translation.put({ key, locale: "zh", value: { text: "Translation" } });
      assert.ok(await translation.get(key, "zh"));
      rejectRecord = true;
      await assert.rejects(translation.clear({ prefix: "cms.template.retry." }), /record cache unavailable/);
      rejectRecord = false;
      await translation.clear({ prefix: "cms.template.retry." });
      assert.equal(await translation.get(key, "zh"), undefined);
      await translation.submit("site", key, { text: "Second source" });
      await translation.put({ key, locale: "zh", value: { text: "Second translation" } });
      assert.ok(await translation.get(key, "zh"));
      rejectRecord = true;
      await assert.rejects(translation.clear({ key }), /record cache unavailable/);
      rejectRecord = false;
      await translation.clear({ key });
      assert.equal(await translation.get(key, "zh"), undefined);
    } finally { database.close(); }
  });

  it("matches a prefix by code point and keeps suffix matching case sensitive", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-translation-prefix-"));
    const Sqlite = await loadSqliteConstructor();
    const sqlite = createSqliteDatabase(join(directory, "default.sqlite"), Sqlite);
    const { translation } = await openTranslation(directory, sqlite);
    try {
      sqlite.execute(renderSqlSchema(applicationDatabaseSchema));
      await translation.put({ key: "cms.site.😀.title", locale: "en", value: { title: "\u56fe" } });
      await translation.put({ key: "cms.sitemap", locale: "en", value: { title: "\u56fe" } });
      await translation.put({ key: "cms.site.Document", locale: "en", value: { title: "Doc" } });
      const prefixed = await translation.list({ keyPrefix: "cms.site.", page: 1, pageSize: 20 });
      assert.deepEqual(
        prefixed.items.map((item) => item.key),
        ["cms.site.Document", "cms.site.😀.title"],
      );
      assert.equal((await translation.list({ keyPrefix: "cms.site", page: 1, pageSize: 20 })).total, 3);
      assert.equal((await translation.list({ keySuffix: ".document", page: 1, pageSize: 20 })).total, 0);
      await assert.rejects(
        () => translation.list({ page: 0, pageSize: 1 }),
        (error: unknown) => error instanceof TranslationValidationError,
      );
      await assert.rejects(
        () => translation.list({ page: 1, pageSize: 101 }),
        (error: unknown) => error instanceof TranslationValidationError,
      );
      await assert.rejects(
        () => translation.list({ page: Number.MAX_SAFE_INTEGER, pageSize: 100 }),
        (error: unknown) => error instanceof TranslationValidationError,
      );
      await assert.rejects(
        () => translation.list({ keyPrefix: "CMS", page: 1, pageSize: 1 }),
        (error: unknown) => error instanceof TranslationValidationError,
      );
      await assert.rejects(
        () => translation.list({ keySuffix: ".Document", page: 1, pageSize: 1 }),
        (error: unknown) => error instanceof TranslationValidationError,
      );
      await assert.rejects(
        () => translation.list({ key: "", page: 1, pageSize: 1 }),
        (error: unknown) => error instanceof TranslationValidationError,
      );
      await assert.rejects(
        () => translation.list({ keyPrefix: "", page: 1, pageSize: 1 }),
        (error: unknown) => error instanceof TranslationValidationError,
      );
      await assert.rejects(
        () => translation.list({ keySuffix: "", page: 1, pageSize: 1 }),
        (error: unknown) => error instanceof TranslationValidationError,
      );
      await assert.rejects(
        () => translation.list({ locale: "", page: 1, pageSize: 1 }),
        (error: unknown) => error instanceof TranslationValidationError,
      );
      await assert.rejects(
        () => translation.list({ keyPrefixes: "cms" as never, page: 1, pageSize: 1 }),
        (error: unknown) => error instanceof TranslationValidationError,
      );
      await assert.rejects(
        () => translation.put({ key: "cms.site.title", locale: "en", value: undefined as never }),
        (error: unknown) => error instanceof TranslationValidationError,
      );
      assert.equal(await translation.deletePrefix("cms.site."), 2);
      assert.deepEqual((await translation.get("cms.sitemap", "en"))?.value, { title: "\u56fe" });
    } finally {
      sqlite.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("rejects a stale revision after another write commits", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-translation-race-"));
    const Sqlite = await loadSqliteConstructor();
    const sqlite = createSqliteDatabase(join(directory, "default.sqlite"), Sqlite);
    const held = holdFirstRead(sqlite);
    const { cache, translation } = await openTranslation(directory, sqlite);
    const slow = createTranslationService({ cache, database: held.database });
    const fast = translation;
    try {
      sqlite.execute(renderSqlSchema(applicationDatabaseSchema));
      await fast.put({ key: "cms.site.title", locale: "en", value: { title: "old" } });
      held.arm();
      const writing = slow.put({
        key: "cms.site.title",
        locale: "en",
        value: { title: "slow" },
        expectedRevision: 1,
      });
      await held.opened;
      assert.equal(
        (await fast.put({ key: "cms.site.title", locale: "en", value: { title: "fast" }, expectedRevision: 1 })).revision,
        2,
      );
      held.release();
      await assert.rejects(writing, (error: unknown) => error instanceof TranslationConflictError);
      assert.deepEqual((await fast.get("cms.site.title", "en"))?.value, { title: "fast" });
      assert.equal((await fast.get("cms.site.title", "en"))?.revision, 2);

      await fast.put({ key: "cms.site.removed", locale: "en", value: { title: "gone" } });
      held.arm();
      const removed = slow.put({
        key: "cms.site.removed",
        locale: "en",
        value: { title: "slow" },
        expectedRevision: 1,
      });
      await held.opened;
      assert.equal(await fast.delete("cms.site.removed", "en", 1), true);
      held.release();
      await assert.rejects(removed, (error: unknown) => error instanceof TranslationConflictError);
      assert.equal(await fast.get("cms.site.removed", "en"), undefined);
      const left = await sqlite
        .prepare("select count(*) as total from translation_records where key = ?")
        .bind("cms.site.removed")
        .first<{ total: number }>();
      assert.equal(Number(left?.total), 0);
    } finally {
      held.release();
      sqlite.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("reads one record from cache and writes the cache on update and delete", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-translation-cache-"));
    const Sqlite = await loadSqliteConstructor();
    const sqlite = createSqliteDatabase(join(directory, "default.sqlite"), Sqlite);
    let queries = 0;
    const database = trackDatabase(sqlite, () => {
      queries += 1;
    });
    const { cache, translation } = await openTranslation(directory, database);
    const held = holdFirstRead(sqlite);
    const reading = createTranslationService({ cache, database: held.database });
    try {
      sqlite.execute(renderSqlSchema(applicationDatabaseSchema));
      assert.equal(await translation.get("cms.site.title", "en"), undefined);
      await assert.rejects(
        () => translation.delete("cms.site.title", "en", 1.5),
        (error: unknown) => error instanceof TranslationValidationError,
      );
      await assert.rejects(
        () => translation.put({ key: "cms.site.title", locale: "en", value: { title: "x" }, expectedRevision: 0 }),
        (error: unknown) => error instanceof TranslationValidationError,
      );
      await translation.put({ key: "cms.site.title", locale: "en", value: { title: "old" } });
      const afterWrite = queries;
      assert.deepEqual((await translation.get("cms.site.title", "en"))?.value, { title: "old" });
      assert.equal(queries, afterWrite);
      const cacheKey = "translation:record:en:cms.site.title";
      assert.equal(JSON.parse((await cache.get(cacheKey)) ?? "").record.value.title, "old");
      await cache.put(cacheKey, JSON.stringify({ revision: 1e21, record: null }), { expirationTtl: 300 });
      const afterPoison = queries;
      assert.deepEqual((await translation.get("cms.site.title", "en"))?.value, { title: "old" });
      assert.equal(queries, afterPoison + 1);
      assert.equal(JSON.parse((await cache.get(cacheKey)) ?? "").record.value.title, "old");

      const replacedObject = await sqlite
        .prepare("select value_json from translation_records where key = ? and locale = ?")
        .bind("cms.site.title", "en")
        .first<{ value_json: string }>();
      assert.equal(JSON.parse(replacedObject?.value_json ?? "").title, "old");
      await sqlite
        .prepare("update translation_records set value_json = ? where key = ? and locale = ?")
        .bind(JSON.stringify({ title: "database" }), "cms.site.title", "en")
        .run();
      assert.deepEqual((await translation.get("cms.site.title", "en"))?.value, { title: "old" });

      await cache.delete(cacheKey);
      await cache.put(cacheKey, JSON.stringify({ revision: 1, record: { revision: 1 } }), { expirationTtl: 300 });
      assert.deepEqual((await translation.get("cms.site.title", "en"))?.value, { title: "database" });
      assert.equal(JSON.parse((await cache.get(cacheKey)) ?? "").record.value.title, "database");
      await cache.put(
        cacheKey,
        JSON.stringify({
          revision: 9,
          record: {
            key: "other",
            locale: "en",
            value: { title: "wrong" },
            revision: 9,
            createdAt: "2020-01-01T00:00:00.000Z",
            updatedAt: "2020-01-01T00:00:00.000Z",
          },
        }),
        { expirationTtl: 300 },
      );
      assert.deepEqual((await translation.get("cms.site.title", "en"))?.value, { title: "database" });
      assert.equal(JSON.parse((await cache.get(cacheKey)) ?? "").record.key, "cms.site.title");

      assert.equal(
        (await translation.put({ key: "cms.site.title", locale: "en", value: { title: "new" }, expectedRevision: 1 }))
          .revision,
        2,
      );
      assert.deepEqual((await translation.get("cms.site.title", "en"))?.value, { title: "new" });
      assert.equal(await translation.delete("cms.site.title", "en", 2), true);
      assert.equal(await translation.get("cms.site.title", "en"), undefined);
      assert.equal(JSON.parse((await cache.get(cacheKey)) ?? "").record, null);

      await translation.put({ key: "cms.site.title", locale: "en", value: { title: "again" } });
      await cache.delete(cacheKey);
      held.arm();
      const pending = reading.get("cms.site.title", "en");
      await held.opened;
      assert.equal(await translation.delete("cms.site.title", "en", 1), true);
      held.release();
      assert.deepEqual((await pending)?.value, { title: "again" });
      assert.equal(await translation.get("cms.site.title", "en"), undefined);
      const large = "x".repeat(1024 * 1024 + 8);
      await translation.put({ key: "cms.site.large", locale: "en", value: { title: large } });
      const largeKey = "translation:record:en:cms.site.large";
      const stored = JSON.parse((await cache.get(largeKey)) ?? "") as { revision: number; record: { value: { title: string } }; bypass?: boolean };
      assert.equal(stored.bypass, undefined);
      assert.equal(stored.record.value.title, large);
      const largeRow = await sqlite
        .prepare("select value_json from translation_records where key = ? and locale = ?")
        .bind("cms.site.large", "en")
        .first<{ value_json: string }>();
      assert.equal(JSON.parse(largeRow?.value_json ?? "").title, large);
      await cache.put(
        largeKey,
        JSON.stringify({ revision: stored.revision, record: null, bypass: true }),
        { expirationTtl: 300 },
      );
      assert.equal(((await translation.get("cms.site.large", "en"))?.value as { title: string }).title, large);
      assert.equal(JSON.parse((await cache.get(largeKey)) ?? "").record.value.title, large);
      assert.equal(await translation.delete("cms.site.large", "en", stored.revision), true);

      const oversized = "\u754c".repeat(370_000);
      const oversizedRecord = await translation.put({ key: "cms.site.large", locale: "en", value: oversized });
      assert.equal(JSON.parse((await cache.get(largeKey))!).bypass, true);
      assert.equal((await translation.get("cms.site.large", "en"))?.value, oversized);
      assert.equal(JSON.parse((await cache.get(largeKey))!).bypass, true);
      await cache.delete(largeKey);
      assert.equal((await translation.get("cms.site.large", "en"))?.value, oversized);
      assert.equal(JSON.parse((await cache.get(largeKey))!).bypass, true);

      assert.equal(await translation.delete("cms.site.large", "en", oversizedRecord.revision), true);

      const longKey = `cms.${"a".repeat(500)}`;
      await translation.put({ key: longKey, locale: "en", value: { title: "long" } });
      assert.equal(await cache.get(`translation:record:en:${longKey}`), null);
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`en\0${longKey}`));
      const hex = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
      const shadowKey = `sha256:${hex}`;
      await translation.put({ key: shadowKey, locale: "en", value: { title: "shadow" } });
      const beforeLongRead = queries;
      assert.deepEqual((await translation.get(longKey, "en"))?.value, { title: "long" });
      assert.deepEqual((await translation.get(shadowKey, "en"))?.value, { title: "shadow" });
      assert.equal(queries, beforeLongRead);
      assert.equal(await translation.deletePrefix("cms."), 1);
      const beforePrefixRead = queries;
      assert.equal(await translation.get(longKey, "en"), undefined);
      assert.deepEqual((await translation.get(shadowKey, "en"))?.value, { title: "shadow" });
      assert.equal(queries, beforePrefixRead);
    } finally {
      held.release();
      sqlite.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("opens translation from the app", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-translation-app-"));
    const server = await startLocalS3();
    const app = createServiceAppContext({
      environment: {
        DATABASE_FILE: join(directory, "default.sqlite"),
        CACHE_DIR: join(directory, "cache"),
        S3_ENDPOINT: server.origin,
        S3_PUBLIC_ENDPOINT: server.origin,
        S3_BUCKET: server.bucket,
        S3_ACCESS_KEY_ID: "S3RVER",
        S3_SECRET_ACCESS_KEY: "S3RVER",
        S3_FORCE_PATH_STYLE: "true",
      },
      deployment: "standalone",
      mode: "test",
    });
    try {
      const database = await app.database();
      const executable = database as typeof database & { execute?(sql: string): void };
      if (typeof executable.execute !== "function") throw new Error("database execute is missing");
      executable.execute(renderSqlSchema(applicationDatabaseSchema));
      const translation = await app.translation();
      assert.equal(await app.translation(), translation);
      const created = await translation.put({ key: "cms.site.title", locale: "en", value: { title: "sitenera" } });
      assert.equal(created.revision, 1);
      assert.deepEqual((await translation.get("cms.site.title", "en"))?.value, { title: "sitenera" });
    } finally {
      await (await app.database()).close?.();
      await server.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("requires an admin session to list and revise translations", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-translation-admin-"));
    const server = await startLocalS3();
    const app = createServiceAppContext({
      environment: {
        DATABASE_FILE: join(directory, "default.sqlite"),
        CACHE_DIR: join(directory, "cache"),
        APP_KEY: rootKey,
        S3_ENDPOINT: server.origin,
        S3_PUBLIC_ENDPOINT: server.origin,
        S3_BUCKET: server.bucket,
        S3_ACCESS_KEY_ID: "S3RVER",
        S3_SECRET_ACCESS_KEY: "S3RVER",
        S3_FORCE_PATH_STYLE: "true",
      },
      deployment: "standalone",
      mode: "test",
    });
    try {
      const database = await app.database();
      for (const statement of renderSqlSchema(applicationDatabaseSchema)
        .split(";")
        .map((part) => part.trim())
        .filter(Boolean)) {
        await database.prepare(statement).run();
      }
      const runtime = await openServiceRuntime(adminApplication, app);
      const gateway = createServiceGateway(runtime);
      await assert.rejects(
        () => runtime.call("GET admin.translation.list"),
        (error: unknown) => error instanceof ServiceFailure && error.status === 401,
      );
      const accountId = crypto.randomUUID();
      const now = new Date().toISOString();
      await database
        .prepare(
          "insert into admin_accounts (id, account, email, name, password_hash, status, last_login_at, created_at, updated_at) values (?, ?, null, ?, ?, 'active', null, ?, ?)",
        )
        .bind(accountId, "admin", "Admin", await (await app.crypto()).hashPassword("admin-password"), now, now)
        .run();
      const opened = await openSession(await app.auth(), adminRealm, database, {
        accountId,
        token: `rt-${crypto.randomUUID()}`,
        client: {
          deviceId: "device-admin",
          deviceName: null,
          clientType: "web",
          ipAddress: null,
          userAgent: null,
        },
      });
      const access = await issueAccess(await app.auth(), adminRealm, database, opened.sessionId);
      assert.ok(access);
      const headers = { authorization: `Bearer ${access.accessToken}` };
      const generated = await runtime.call("POST admin.translation.generate", {
        headers,
        body: { sourceLocale: "en", targetLocale: "zh-CN", value: { title: "Harbor" } },
      });
      assert.equal(generated.result.type, "json");
      if (generated.result.type === "json") {
        const data = generated.result.data as { synced: boolean; value: { title: string } };
        assert.equal(data.synced, true);
        assert.deepEqual(data.value, { title: "Harbor" });
      }
      await assert.rejects(
        () => runtime.call("POST admin.translation.ui", {
          headers,
          body: { locale: "zh", texts: ["Page background"] },
        }),
        (error: unknown) => error instanceof ServiceFailure && error.status === 400 && error.code === "translation_invalid",
      );
      const english = await runtime.call("POST admin.translation.scenes", {
        headers,
        body: { locale: "en", scenes: [{ key: "admin-ui.dashboard", context: "dashboard", texts: { "0123456789ab": "Dashboard" } }] },
      });
      assert.equal(english.result.type, "json");
      if (english.result.type === "json") assert.deepEqual(english.result.data, { locale: "en", submitted: 0 });
      await assert.rejects(
        () => runtime.call("POST admin.translation.scenes", {
          headers,
          body: { locale: "zh", scenes: [{ key: "admin-ui.dashboard", context: "dashboard", texts: { "0123456789ab": "Dashboard" } }] },
        }),
        (error: unknown) => error instanceof ServiceFailure && error.status === 400 && error.code === "translation_invalid",
      );
      for (const scene of [
        { key: "cms.dashboard", context: "x", texts: { "0123456789ab": "Dashboard" } },
        { key: "admin-ui.dashboard", context: "x", texts: { "not-a-hash": "Dashboard" } },
        { key: "admin-ui.dashboard", context: "x", texts: { "0123456789ab": "  " } },
      ]) {
        await assert.rejects(
          () => runtime.call("POST admin.translation.scenes", { headers, body: { locale: "zh", scenes: [scene] } }),
          (error: unknown) => error instanceof ServiceFailure && error.status === 400,
        );
      }
      const created = await runtime.call("PATCH admin.translation.update", {
        headers,
        body: { key: "cms.site.title", locale: "zh-CN", value: { title: "\u7ad9\u70b9" } },
      });
      assert.equal(created.result.type, "json");
      if (created.result.type === "json") {
        const data = created.result.data as { locale: string; revision: number };
        assert.equal(data.locale, "zh-cn");
        assert.equal(data.revision, 1);
      }
      const listed = await gateway(
        new Request("http://service.example/_/admin/translation/list?keyPrefix=cms.site.&locale=zh-cn", { headers }),
      );
      assert.equal(listed.status, 200);
      assert.equal((await listed.json()).data.total, 1);
      const read = await runtime.call("GET admin.translation.read", {
        headers,
        query: { key: "cms.site.title", locale: "zh-cn" },
      });
      assert.equal(read.result.type, "json");
      if (read.result.type === "json") {
        assert.deepEqual((read.result.data as { value: unknown }).value, { title: "\u7ad9\u70b9" });
      }
      await database
        .prepare(
          "insert into translation_sources (key, group_key, source_locale, source_json, checksum, version, updated_at) values (?, ?, ?, ?, ?, ?, ?)",
        )
        .bind("cms.site.title", "site.test", "en-us", "{}", "a".repeat(64), 2, now)
        .run();
      const pinned = await runtime.call("PATCH admin.translation.update", {
        headers,
        body: { key: "cms.site.title", locale: "zh-cn", value: { title: "\u65e7\u7248" }, expectedRevision: 1, sourceVersion: 1 },
      });
      assert.equal(pinned.result.type, "json");
      if (pinned.result.type === "json") {
        const data = pinned.result.data as { revision: number; sourceVersion: number | null };
        assert.equal(data.revision, 2);
        assert.equal(data.sourceVersion, 1);
      }
      const cleared = await runtime.call("PATCH admin.translation.update", {
        headers,
        body: { key: "cms.site.title", locale: "zh-cn", value: { title: "\u672a\u5bf9\u9f50" }, expectedRevision: 2, sourceVersion: null },
      });
      assert.equal(cleared.result.type, "json");
      if (cleared.result.type === "json") {
        const data = cleared.result.data as { revision: number; sourceVersion: number | null };
        assert.equal(data.revision, 3);
        assert.equal(data.sourceVersion, null);
      }
      await assert.rejects(
        () => runtime.call("PATCH admin.translation.update", {
          headers,
          body: { key: "cms.site.title", locale: "zh-cn", value: { title: "\u8fc7\u671f" }, expectedRevision: 9 },
        }),
        (error: unknown) => error instanceof ServiceFailure && error.status === 409 && error.code === "translation_conflict",
      );
      const removed = await runtime.call("DELETE admin.translation.delete", {
        headers,
        body: { key: "cms.site.title", locale: "zh-cn", expectedRevision: 3 },
      });
      assert.equal(removed.result.type, "json");
      if (removed.result.type === "json") {
        const data = removed.result.data as { locale: string; deleted: boolean };
        assert.equal(data.deleted, true);
        assert.equal(data.locale, "zh-cn");
      }
      await assert.rejects(
        () => runtime.call("GET admin.translation.read", {
          headers,
          query: { key: "cms.site.title", locale: "zh-cn" },
        }),
        (error: unknown) => error instanceof ServiceFailure && error.status === 404 && error.code === "translation_not_found",
      );
    } finally {
      await (await app.database()).close?.();
      await server.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  const mysqlTestUrl = process.env.TEST_MYSQL_URL;
  it("submits Admin scenes and bounds the translation queue on MySQL", { skip: !mysqlTestUrl }, async () => {
    const url = new URL(mysqlTestUrl!);
    assert.equal(url.protocol, "mysql:");
    const schema = `translation_test_${crypto.randomUUID().replaceAll("-", "")}`;
    const connection = await createConnection(url.href);
    const directory = await mkdtemp(join(tmpdir(), "sitenera-translation-mysql-"));
    url.pathname = `/${schema}`;
    const app = createServiceAppContext({
      environment: {
        DATABASE_DRIVER: "mysql",
        DATABASE_URL: url.href,
        CACHE_DIR: join(directory, "cache"),
        APP_KEY: rootKey,
      },
      deployment: "standalone",
      mode: "test",
    });
    try {
      await connection.query(`CREATE DATABASE ${schema} CHARACTER SET utf8mb4`);
      const database = await app.database();
      for (const sql of renderSqlSchema(applicationDatabaseSchema).split(";").map((part) => part.trim()).filter(Boolean)) {
        await database.prepare(sql).run();
      }
      await (await app.config()).set("ai.provider.default", {
        value: { apiKey: "translation-test-key" },
        visibility: "private",
      });
      const accountId = crypto.randomUUID();
      const now = new Date().toISOString();
      await database.prepare(
        "insert into admin_accounts (id, account, name, password_hash, status, created_at, updated_at) values (?, ?, ?, ?, 'active', ?, ?)",
      ).bind(accountId, "admin", "Admin", "unused-password-hash", now, now).run();
      const auth = await app.auth();
      const opened = await openSession(auth, adminRealm, database, {
        accountId,
        token: `rt-${crypto.randomUUID()}`,
        client: { deviceId: "device-admin", deviceName: null, clientType: "web", ipAddress: null, userAgent: null },
      });
      const access = await issueAccess(auth, adminRealm, database, opened.sessionId);
      assert.ok(access);
      const headers = { authorization: `Bearer ${access.accessToken}`, "content-type": "application/json" };
      await import("@service/app/background-modules.ts");
      const background = await openBackgroundRuntime(app);
      const transport = background.transport as MemoryQueueRuntime;
      try {
        const gateway = createServiceGateway(await openServiceRuntime(adminApplication, app));
        const limit = translationSettings().inFlightLimit;
        const batches = Array.from({ length: 12 }, (_, batch) =>
          Array.from({ length: 25 }, (_, index) => ({
            key: `admin-ui.scene-${batch}-${index}`,
            context: "Dashboard",
            texts: { "0123456789ab": "Dashboard" },
          })),
        );
        async function submit(batch: (typeof batches)[number]) {
          const response = await gateway(new Request("http://service.example/_/admin/translation/scenes", {
            method: "POST",
            headers,
            body: JSON.stringify({ locale: "zh", scenes: batch }),
          }));
          const body = await response.json();
          assert.equal(response.status, 200, JSON.stringify(body));
          assert.deepEqual(body.data, { locale: "zh", submitted: batch.length });
        }
        const submissions = await Promise.allSettled(batches.map(submit));
        for (const outcome of submissions) {
          if (outcome.status === "rejected") throw outcome.reason;
        }
        await submit(batches[0]!.slice(0, 1));
        assert.equal(await countTranslationModelInFlight(database, new Date().toISOString()), limit);
        const deferred = await database.prepare("select count(*) as total from translation_work where state = 'queued' and next_attempt_at <= ?")
          .bind(new Date().toISOString()).first<{ total: number }>();
        assert.equal(Number(deferred?.total), batches.flat().length - limit);

        const messages: unknown[] = [];
        let executeJob: ((payload: TranslatePayload) => Promise<void>) | undefined;
        await transport.startConsumers(async (message) => {
          const envelope = parseBackgroundTransportEnvelope(message);
          if (envelope.kind === "job" && envelope.delivery === "direct" && envelope.jobKey === "translation.translate-key") {
            messages.push(envelope.payload);
            if (executeJob) await executeJob(requiredPayload(translateMessages([envelope.payload])[0]));
          }
          return { status: "completed" };
        });
        await transport.flush();
        const jobs = translateMessages(messages);
        assert.equal(jobs.length, limit);
        assert.equal(new Set(jobs.map((job) => job.key)).size, limit);
        for (const job of jobs) assert.deepEqual(job, await workPayload(database, job.key, "zh"));

        const late = requiredPayload(jobs[0]);
        const elapsed = Date.now();
        await database.prepare("update translation_work set next_attempt_at = ? where attempt_id = ?")
          .bind(new Date(elapsed).toISOString(), late.attemptId).run();
        assert.equal((await fillTranslationSlots({ database, queue: await app.queue() })).dispatched, 1);
        assert.deepEqual(await workPayload(database, late.key, "zh"), late);
        assert.equal(await claimTranslationWork(database, late, new Date(elapsed - 1).toISOString()), false);
        assert.equal(await countTranslationModelInFlight(database, new Date().toISOString()), limit);

        const expired = requiredPayload(jobs[1]);
        await database.prepare("update translation_work set state = 'running', lease_until = ?, attempt_count = ? where attempt_id = ?")
          .bind("2000-01-01T00:00:00.000Z", translationSettings().maxRetries + 1, expired.attemptId).run();
        assert.equal(await renewTranslationWork(database, expired), false);
        await failTranslationWork(database, expired, new Error("Expired worker"));
        assert.equal(await workState(database, expired.key, "zh"), "running");
        const refill = await fillTranslationSlots({ database, queue: await app.queue() });
        await transport.flush();
        assert.equal(refill.dispatched, 1);
        assert.equal(await workState(database, expired.key, "zh"), "failed");
        assert.equal(translateMessages(messages).length, limit + 2);
        assert.equal(await countTranslationModelInFlight(database, new Date().toISOString()), limit);

        const { runTranslateKey } = await import("@service/common/translation/run.ts");
        let modelCalls = 0;
        const dependencies = {
          database,
          cache: await app.cache(),
          translation: await app.translation(),
          queue: await app.queue(),
          ai: { async run() {
            modelCalls++;
            return { text: "{}", json: { "0": "\u4eea\u8868\u76d8" }, model: "fixture", finishReason: "stop" as const, steps: [], usage: {} };
          } },
        };
        executeJob = (payload) => runTranslateKey(dependencies, payload);
        const inactiveAttempts = new Set([expired.attemptId, late.attemptId]);
        await Promise.all(translateMessages(messages).filter((job) => !inactiveAttempts.has(job.attemptId)).map(executeJob));
        await transport.flush();
        const completed = await database.prepare("select count(*) as total from translation_records where origin = 'translated'")
          .first<{ total: number }>();
        assert.equal(Number(completed?.total), batches.flat().length - 1);
        assert.equal(modelCalls, Number(completed?.total));

        const progressResponse = await gateway(new Request("http://service.example/_/admin/translation/progress", { headers }));
        const progressBody = await progressResponse.json();
        assert.equal(progressResponse.status, 200, JSON.stringify(progressBody));
        assert.equal(progressBody.data.declared.sources, batches.flat().length);

        const { prepareTranslationSourceIntent, readTranslationSourceIntents, reconcileTranslationSourceIntents } =
          await import("@service/common/translation/service.ts");
        const groupKey = "site.mysql-source-intent";
        const key = "test.mysql-source-intent";
        const owner = { type: "document", id: "mysql" };
        const translation = await app.translation();
        await declareGroup(translation, groupKey, []);
        for (const [revision, source] of [[1, "Original source"], [2, "Updated source"]] as const) {
          await prepareTranslationSourceIntent(database, { groupKey, key, owner, revision, source }).run();
          assert.deepEqual(await reconcileTranslationSourceIntents(database, translation, { groupKey }), { failed: 0 });
          assert.equal((await translation.readSource(key))?.source, source);
          assert.equal((await readTranslationSourceIntents(database, [key])).get(key)?.state, "ready");
        }
      } finally {
        await background.close();
      }
    } finally {
      try {
        await (await app.database()).close?.();
        await connection.query(`DROP DATABASE IF EXISTS ${schema}`);
      } finally {
        await connection.end();
        await rm(directory, { recursive: true, force: true });
      }
    }
  });

  it("registers a source before queueing a light translation", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-translation-source-"));
    const Sqlite = await loadSqliteConstructor();
    const sqlite = createSqliteDatabase(join(directory, "default.sqlite"), Sqlite);
    const messages: unknown[] = [];
    const queue = {
      async enqueue(input: { payload: unknown }) {
        messages.push(input.payload);
      },
    };
    const cache = await openCache({ CACHE_DIR: join(directory, "cache") });
    const translation = createTranslationService({ cache, database: sqlite, queue: queue as never });
    try {
      sqlite.execute(renderSqlSchema(applicationDatabaseSchema));
      await declareGroup(translation, "site.site-1", ["zh-CN"]);
      messages.length = 0;
      await translation.submit("site.site-1", "test.translation.value-1", { sourceChecksum: "abc", value: "Harbor" });
      const source = await sqlite
        .prepare("select group_key as groupKey, source_locale as sourceLocale from translation_sources where key = ?")
        .bind("test.translation.value-1")
        .first<{ groupKey: string; sourceLocale: string }>();
      assert.equal(source?.groupKey, "site.site-1");
      assert.equal(source?.sourceLocale, "en");
      const first = translateMessages(messages);
      assert.equal(first.length, 1);
      assert.equal(first[0]?.groupKey, "site.site-1");
      assert.equal(first[0]?.key, "test.translation.value-1");
      assert.equal(first[0]?.version, 1);
      assert.equal(first[0]?.locale, "zh-cn");
      assert.equal(
        (await sqlite.prepare("select version from translation_sources where key = ?").bind("test.translation.value-1").first<{ version: number }>())?.version,
        1,
      );
      const { runTranslateKey, runSyncGroup } = await import("@service/common/translation/run.ts");
      const dependencies = { database: sqlite, cache, translation, queue: queue as never };
      await runTranslateKey(dependencies, requiredPayload(first[0]));
      assert.equal(await translation.get("test.translation.value-1", "zh-cn"), undefined);
      assert.equal(await workState(sqlite, "test.translation.value-1", "zh-cn"), "queued");
      assert.equal(messages.length, 1);
      await translation.submit("site.site-1", "test.translation.value-1", { sourceChecksum: "abc", value: "Harbor" });
      assert.equal(messages.length, 1);
      const checksum = (
        await sqlite.prepare("select checksum from translation_sources where key = ?").bind("test.translation.value-1").first<{ checksum: string }>()
      )?.checksum;
      const queued = messages.length;
      await translation.put({
        key: "test.translation.value-1",
        locale: "zh-cn",
        value: { sourceChecksum: "abc", value: "Edited" },
      });
      assert.deepEqual((await translation.get("test.translation.value-1", "zh-cn"))?.value, {
        sourceChecksum: "abc",
        value: "Edited",
      });
      assert.equal(
        (await sqlite.prepare("select checksum from translation_sources where key = ?").bind("test.translation.value-1").first<{ checksum: string }>())?.checksum,
        checksum,
      );
      assert.equal(messages.length, queued);
      await runTranslateKey(dependencies, requiredPayload(first[0]));
      assert.deepEqual((await translation.get("test.translation.value-1", "zh-cn"))?.value, {
        sourceChecksum: "abc",
        value: "Edited",
      });
      assert.equal(messages.length, queued);
      const copiedSource = await translation.readSource("test.translation.value-1");
      const copiedRecords = await translation.list({ key: "test.translation.value-1", page: 1, pageSize: 100 });
      await translation.submit(
        "site.site-1",
        "test.translation.value-2",
        copiedSource?.source ?? { sourceChecksum: "abc", value: "Edited" },
        copiedRecords.items.map((record) => ({ locale: record.locale, value: record.value })),
      );
      assert.equal(
        (await sqlite.prepare("select checksum, version from translation_sources where key = ?").bind("test.translation.value-2").first<{ checksum: string; version: number }>())?.checksum,
        checksum,
      );
      assert.equal(
        (await sqlite.prepare("select version from translation_sources where key = ?").bind("test.translation.value-2").first<{ version: number }>())?.version,
        1,
      );
      assert.equal(messages.length, queued);
      await translation.deletePrefix("test.translation.value-2");
      assert.equal(await sqlite.prepare("select key from translation_sources where key = ?").bind("test.translation.value-2").first(), null);
      await translation.clear({ key: "test.translation.value-1", locale: "zh-cn" });
      assert.equal(await translation.get("test.translation.value-1", "zh-cn"), undefined);
      assert.equal(
        (await sqlite.prepare("select key from translation_sources where key = ?").bind("test.translation.value-1").first<{ key: string }>())?.key,
        "test.translation.value-1",
      );
      await translation.clear({ key: "test.translation.value-1" });
      assert.equal(await sqlite.prepare("select key from translation_sources where key = ?").bind("test.translation.value-1").first(), null);

      messages.length = 0;
      await declareGroup(translation, "site.site-1", ["zh-CN", "fr"]);
      await translation.submit("site.site-1", "test.translation.versioned", { title: "Harbor" });
      const versioned = translateMessages(messages);
      assert.deepEqual(versioned.map((message) => message.locale).sort(), ["fr", "zh-cn"]);
      assert.equal(versioned.every((message) => message.version === 1 && message.key === "test.translation.versioned"), true);
      const versionedChecksum = (
        await sqlite.prepare("select checksum from translation_sources where key = ?").bind("test.translation.versioned").first<{ checksum: string }>()
      )?.checksum ?? "";
      await translation.put({
        key: "test.translation.versioned",
        locale: "zh-cn",
        value: { title: "\u6e2f\u6e7e" },
        origin: "translated",
        sourceChecksum: versionedChecksum,
        sourceVersion: 1,
      });
      const queuedVersion = messages.length;
      await translation.submit("site.site-1", "test.translation.versioned", { title: "Harbor" });
      assert.equal(messages.length, queuedVersion);
      await translation.submit("site.site-1", "test.translation.versioned", { title: "Pier" });
      assert.equal(
        (await sqlite.prepare("select version from translation_sources where key = ?").bind("test.translation.versioned").first<{ version: number }>())?.version,
        2,
      );
      const bumped = translateMessages(messages).filter((message) => message.version === 2);
      assert.deepEqual(bumped.map((message) => message.locale).sort(), ["fr", "zh-cn"]);
      await runTranslateKey(dependencies, { groupKey: "site.site-1", key: "test.translation.versioned", version: 1, locale: "zh-cn", attemptId: "00000000-0000-4000-8000-000000000001" });
      assert.deepEqual((await translation.get("test.translation.versioned", "zh-cn"))?.value, { title: "\u6e2f\u6e7e" });
      assert.equal((await translation.get("test.translation.versioned", "zh-cn"))?.sourceVersion, 1);
      const pierChecksum = (
        await sqlite.prepare("select checksum from translation_sources where key = ?").bind("test.translation.versioned").first<{ checksum: string }>()
      )?.checksum ?? "";
      await translation.put({
        key: "test.translation.versioned",
        locale: "zh-cn",
        value: { title: "\u7559\u4e0b" },
        origin: "translated",
        sourceChecksum: pierChecksum,
        sourceVersion: 2,
      });
      let called = false;
      await runTranslateKey(
        { ...dependencies, ai: { async run() { called = true; return { text: "{}", json: { title: "\u8986\u76d6" }, model: "gpt", finishReason: "stop", steps: [], usage: {} }; } } },
        requiredPayload(bumped.find((message) => message.locale === "zh-cn")),
      );
      assert.equal(called, false);
      assert.deepEqual((await translation.get("test.translation.versioned", "zh-cn"))?.value, { title: "\u7559\u4e0b" });
      await sqlite.prepare("update translation_sources set group_key = ? where key = ?").bind("site.other", "test.translation.versioned").run();
      await runTranslateKey(dependencies, requiredPayload(bumped.find((message) => message.locale === "fr")));
      assert.equal(await translation.get("test.translation.versioned", "fr"), undefined);

      const racing = raceSourceChecksum(sqlite, "test.translation.race");
      const racingTranslation = createTranslationService({ cache, database: racing, queue: queue as never });
      await racingTranslation.submit("site.site-1", "test.translation.race", { title: "Harbor" });
      await racingTranslation.submit("site.site-1", "test.translation.race", { title: "Pier" });
      const raced = await sqlite
        .prepare("select version, source_json as sourceJson from translation_sources where key = ?")
        .bind("test.translation.race")
        .first<{ version: number; sourceJson: string }>();
      assert.equal(raced?.version, 3);
      assert.equal(JSON.parse(raced?.sourceJson ?? "{}").title, "Pier");
      const repeatedKey = "test.translation.same-checksum-race";
      const repeated = createTranslationService({ cache, database: raceSourceChecksum(sqlite, repeatedKey, true) });
      await declareGroup(repeated, "site.checksum-race", []);
      await repeated.submit("site.checksum-race", repeatedKey, "Harbor");
      await repeated.submit("site.checksum-race", repeatedKey, "Pier");
      assert.equal((await repeated.readSource(repeatedKey))?.version, 3);
      const inserting = failFirstInsert(sqlite);
      const insertingTranslation = createTranslationService({ cache, database: inserting, queue: queue as never });
      await insertingTranslation.submit("site.site-1", "test.translation.insert-race", { title: "Harbor" });
      assert.equal(
        (await sqlite.prepare("select version from translation_sources where key = ?").bind("test.translation.insert-race").first<{ version: number }>())?.version,
        1,
      );

      await declareGroup(translation, "site.batch", []);
      messages.length = 0;
      for (let index = 0; index < 11; index += 1) {
        await translation.submit("site.batch", `cms.link.batch.${String(index).padStart(2, "0")}`, { title: String(index) });
      }
      assert.equal(messages.length, 0);
      await translation.setGroupLocales({ groupKey: "site.batch", sourceLocale: "en", locales: ["zh-cn"] });
      assert.deepEqual(messages[0], { groupKey: "site.batch" });
      const { translationSettings } = await import("@service/common/translation/settings.ts");
      const { countTranslationModelInFlight } = await import("@service/common/translation/work.ts");
      const occupied = await countTranslationModelInFlight(sqlite, new Date().toISOString());
      messages.length = 0;
      await runSyncGroup({ database: sqlite, queue: queue as never }, { groupKey: "site.batch" });
      const page = translateMessages(messages);
      const admitted = Math.min(10, Math.max(0, translationSettings().inFlightLimit - occupied));
      assert.equal(page.length, admitted);
      assert.equal(page.every((message) => message.locale === "zh-cn" && message.version === 1), true);
      const waiting = Number((await sqlite.prepare(
        "select count(*) as waiting from translation_work where group_key = ? collate binary and state = 'queued' and next_attempt_at <= ?",
      ).bind("site.batch", new Date().toISOString()).first<{ waiting: number }>())?.waiting ?? 0);
      assert.equal(waiting, 10 - admitted);
      assert.equal(messages.some((message) => message && typeof message === "object" && "cursor" in message && message.cursor === "cms.link.batch.09"), true);
      assert.equal(await translation.get("cms.link.batch.00", "zh-cn"), undefined);
      assert.equal(await translation.get("cms.link.batch.10", "zh-cn"), undefined);
      await translation.clear({ groupKey: "site.batch" });
      assert.equal(
        Number((await sqlite.prepare("select count(*) as total from translation_sources where group_key = ?").bind("site.batch").first<{ total: number }>())?.total),
        0,
      );
    } finally {
      sqlite.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("counts declared group progress and keeps a shape mismatch unwritten", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-translation-progress-"));
    const Sqlite = await loadSqliteConstructor();
    const sqlite = createSqliteDatabase(join(directory, "default.sqlite"), Sqlite);
    const cache = await openCache({ CACHE_DIR: join(directory, "cache") });
    const translation = createTranslationService({ cache, database: sqlite, queue: { async enqueue() {} } as never });
    try {
      sqlite.execute(renderSqlSchema(applicationDatabaseSchema));
      const declared = await translation.setGroupLocales({ groupKey: "site.site-1", sourceLocale: "en", locales: ["zh-CN", "fr"] });
      assert.deepEqual(declared, { added: ["zh-cn", "fr"], removed: [] });
      await translation.submit("site.site-1", "test.translation.value-1", { title: "Harbor" });
      const source = await sqlite
        .prepare("select checksum from translation_sources where key = ?")
        .bind("test.translation.value-1")
        .first<{ checksum: string }>();
      await translation.put({
        key: "test.translation.value-1",
        locale: "zh-cn",
        value: { title: "\u6e2f\u6e7e" },
        origin: "translated",
      });
      const manual = await translation.get("test.translation.value-1", "zh-cn");
      assert.equal(manual?.origin, "translated");
      assert.equal(manual?.sourceChecksum, source?.checksum);
      assert.equal(manual?.sourceVersion, 1);
      const progress = await translation.progress();
      assert.equal(progress.declared.translated, 1);
      assert.equal(progress.declared.expired, 0);
      assert.equal(progress.declared.untranslated, 1);
      assert.equal(progress.undeclaredSources, 0);
      const sources = await translation.listSources({ status: "untranslated", page: 1, pageSize: 20 });
      assert.equal(sources.total, 1);
      assert.equal(sources.items[0]?.key, "test.translation.value-1");
      const detail = await translation.readSource("test.translation.value-1");
      assert.equal(detail?.version, 1);
      assert.deepEqual(detail?.source, { title: "Harbor" });
      assert.deepEqual(detail?.locales.map((item) => item.status).sort(), ["translated", "untranslated"]);
      const { runTranslateKey } = await import("@service/common/translation/run.ts");
      const job = { database: sqlite, cache, translation, queue: { async enqueue() {} } as never };
      let called = false;
      await runTranslateKey(
        {
          ...job,
          ai: {
            async run() {
              called = true;
              return { text: "{}", json: { title: "\u8986\u76d6" }, model: "gpt", finishReason: "stop", steps: [], usage: {} };
            },
          },
        },
        await workPayload(sqlite, "test.translation.value-1", "zh-cn"),
      );
      assert.equal(called, false);
      assert.equal((await translation.get("test.translation.value-1", "zh-cn"))?.origin, "translated");
      await runTranslateKey(
        {
          ...job,
          ai: {
            async run() {
              return { text: "{}", json: { extra: true }, model: "gpt", finishReason: "stop", steps: [], usage: {} };
            },
          },
        },
        await workPayload(sqlite, "test.translation.value-1", "fr"),
      );
      assert.equal(await translation.get("test.translation.value-1", "fr"), undefined);
      assert.deepEqual((await translation.get("test.translation.value-1", "zh-cn"))?.value, { title: "\u6e2f\u6e7e" });
      await translation.put({
        key: "test.translation.value-1",
        locale: "fr",
        value: { title: "\u6e2f\u6e7e" },
      });
      await sqlite.prepare("update translation_work set state = 'queued', next_attempt_at = ? where key = ? collate binary and locale = 'fr'")
        .bind(new Date(Date.now() + 60_000).toISOString(), "test.translation.value-1").run();
      await runTranslateKey(
        {
          ...job,
          ai: {
            async run(input) {
              const prompt = JSON.parse(input.prompt ?? "{}") as { previous?: { title?: string } };
              assert.equal(prompt.previous?.title, "\u6e2f\u6e7e");
              return { text: "{}", json: { title: "\u6e2f\u6e7e" }, model: "gpt", finishReason: "stop", steps: [], usage: {} };
            },
          },
        },
        await workPayload(sqlite, "test.translation.value-1", "fr"),
      );
      const translated = await translation.get("test.translation.value-1", "fr");
      assert.equal(translated?.origin, "translated");
      assert.equal(translated?.sourceChecksum, source?.checksum);
      assert.equal(translated?.sourceVersion, 1);
      const narrowed = await translation.setGroupLocales({ groupKey: "site.site-1", sourceLocale: "en", locales: ["fr"] });
      assert.deepEqual(narrowed, { added: [], removed: ["zh-cn"] });
      assert.deepEqual((await translation.get("test.translation.value-1", "zh-cn"))?.value, { title: "\u6e2f\u6e7e" });
      await translation.clear({ groupKey: "site.site-1" });
      assert.equal(await sqlite.prepare("select group_key from translation_groups where group_key = ?").bind("site.site-1").first(), null);
    } finally {
      sqlite.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("omits a previous translation whose shape no longer matches the source", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-translation-previous-shape-"));
    const Sqlite = await loadSqliteConstructor();
    const sqlite = createSqliteDatabase(join(directory, "default.sqlite"), Sqlite);
    const cache = await openCache({ CACHE_DIR: join(directory, "cache") });
    const translation = createTranslationService({ cache, database: sqlite, queue: { async enqueue() {} } as never });
    try {
      sqlite.execute(renderSqlSchema(applicationDatabaseSchema));
      const source = { slots: { header: { "header-1": { settings: { wordmark: "Studio" } } } } };
      await declareGroup(translation, "site.site-1", ["zh-CN"]);
      await translation.submit("site.site-1", "cms.layout.shape", { slots: { header: [] }, settings: { brandName: "Old" } });
      await translation.put({
        key: "cms.layout.shape",
        locale: "zh-cn",
        value: { slots: { header: [] }, settings: { brandName: "\u65e7" } },
        origin: "translated",
      });
      await translation.submit("site.site-1", "cms.layout.shape", source);
      const { runTranslateKey } = await import("@service/common/translation/run.ts");
      let prompt: { previous?: unknown; value?: unknown } | undefined;
      await runTranslateKey(
        {
          database: sqlite,
          cache,
          translation,
          queue: { async enqueue() {} } as never,
          ai: {
            async run(input) {
              prompt = JSON.parse(input.prompt ?? "{}") as { previous?: unknown; value?: unknown };
              return { text: "{}", json: { slots: { header: { "header-1": { settings: { wordmark: "\u5de5\u4f5c\u5ba4" } } } } }, model: "gpt", finishReason: "stop", steps: [], usage: {} };
            },
          },
        },
        await workPayload(sqlite, "cms.layout.shape", "zh-cn"),
      );
      assert.equal(prompt?.previous, undefined);
      assert.deepEqual(prompt?.value, source);
      assert.deepEqual((await translation.get("cms.layout.shape", "zh-cn"))?.value, {
        slots: { header: { "header-1": { settings: { wordmark: "\u5de5\u4f5c\u5ba4" } } } },
      });
    } finally {
      sqlite.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("classifies translated, expired, and untranslated locales", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-translation-statuses-"));
    const Sqlite = await loadSqliteConstructor();
    const sqlite = createSqliteDatabase(join(directory, "default.sqlite"), Sqlite);
    const cache = await openCache({ CACHE_DIR: join(directory, "cache") });
    const translation = createTranslationService({ cache, database: sqlite, queue: { async enqueue() {} } as never });
    try {
      sqlite.execute(renderSqlSchema(applicationDatabaseSchema));
      await translation.setGroupLocales({
        groupKey: "site.progress",
        sourceLocale: "en",
        locales: ["zh-cn", "fr", "de", "ja", "es", "pt", "it"],
      });
      await translation.submit("site.progress", "test.translation.progress", { title: "Harbor" });
      const source = await sqlite
        .prepare("select checksum, version from translation_sources where key = ?")
        .bind("test.translation.progress")
        .first<{ checksum: string; version: number }>();
      const checksum = source?.checksum ?? "";
      assert.match(checksum, /^[0-9a-f]{64}$/);
      assert.equal(source?.version, 1);
      await translation.put({
        key: "test.translation.progress",
        locale: "zh-cn",
        value: { title: "\u6e2f\u6e7e" },
        origin: "translated",
        sourceChecksum: checksum,
        sourceVersion: 1,
      });
      await translation.put({
        key: "test.translation.progress",
        locale: "pt",
        value: { title: "\u4eba\u5de5" },
        origin: "translated",
        sourceChecksum: checksum,
        sourceVersion: 1,
      });
      await translation.put({
        key: "test.translation.progress",
        locale: "fr",
        value: { title: "Harbor" },
        origin: "translated",
        sourceChecksum: checksum,
        sourceVersion: 1,
      });
      await sqlite
        .prepare("update translation_records set origin = 'copied' where key = ? and locale = 'fr'")
        .bind("test.translation.progress")
        .run();
      await translation.put({
        key: "test.translation.progress",
        locale: "de",
        value: { title: "Hafen" },
        origin: "translated",
        sourceChecksum: checksum,
        sourceVersion: 2,
      });
      assert.deepEqual((await translation.get("test.translation.progress", "de"))?.value, { title: "Hafen" });
      await translation.put({
        key: "test.translation.progress",
        locale: "es",
        value: { title: "\u65e7" },
      });
      await translation.put({
        key: "test.translation.progress",
        locale: "it",
        value: { title: "Porto" },
        origin: "translated",
        sourceChecksum: checksum,
        sourceVersion: null,
      });
      const progress = await translation.progress();
      assert.equal(progress.declared.sources, 1);
      assert.equal(progress.declared.translated, 2);
      assert.equal(progress.declared.expired, 1);
      assert.equal(progress.declared.untranslated, 4);
      assert.equal(progress.declared.targets, 7);
      assert.equal(
        progress.declared.translated + progress.declared.expired + progress.declared.untranslated,
        progress.declared.targets,
      );
      const detail = await translation.readSource("test.translation.progress");
      assert.deepEqual(
        detail?.locales.map((item) => [item.locale, item.status]),
        [
          ["de", "expired"],
          ["es", "untranslated"],
          ["fr", "untranslated"],
          ["it", "untranslated"],
          ["ja", "untranslated"],
          ["pt", "translated"],
          ["zh-cn", "translated"],
        ],
      );
      const labelOf = (item: NonNullable<typeof detail>["locales"][number]) => [
        item.locale,
        item.origin,
        item.sourceVersion,
        translationLocaleLabel(item.status),
      ];
      assert.deepEqual(detail?.locales.map(labelOf), [
        ["de", "translated", 2, "Expired"],
        ["es", null, null, "Untranslated"],
        ["fr", "copied", 1, "Untranslated"],
        ["it", "translated", null, "Untranslated"],
        ["ja", null, null, "Untranslated"],
        ["pt", "translated", 1, "Translated"],
        ["zh-cn", "translated", 1, "Translated"],
      ]);
      assert.equal(translationLocaleLabel("translated"), "Translated");
      assert.equal(translationLocaleLabel("expired"), "Expired");
      assert.equal(translationLocaleLabel("untranslated"), "Untranslated");
      const lease = new Date(Date.now() + 60_000).toISOString();
      await sqlite.prepare(
        "update translation_work set state = 'running', lease_until = ?, next_attempt_at = ? where key = ? collate binary and locale in ('fr', 'ja')",
      ).bind(lease, lease, "test.translation.progress").run();
      await sqlite.prepare("update translation_work set state = 'retry_wait' where key = ? collate binary and locale = 'es'").bind("test.translation.progress").run();
      await sqlite.prepare("update translation_work set state = 'failed', last_error = 'model down' where key = ? collate binary and locale = 'it'").bind("test.translation.progress").run();
      const active = await translation.readSource("test.translation.progress");
      const activeOf = (locale: string) => active?.locales.find((item) => item.locale === locale);
      assert.equal(activeOf("fr")?.translating, true);
      assert.equal(activeOf("ja")?.translating, true);
      assert.equal(activeOf("fr")?.work?.state, "running");
      assert.equal(activeOf("es")?.work?.state, "retry_wait");
      assert.equal(activeOf("it")?.work?.state, "failed");
      assert.equal(activeOf("de")?.work?.state, "queued");
      assert.equal(activeOf("zh-cn")?.translating, false);
      assert.equal(activeOf("de")?.translating, false);
      assert.equal(activeOf("pt")?.origin, "translated");
      assert.equal(activeOf("pt")?.status, "translated");
      assert.equal(activeOf("de")?.status, "expired");
      const behind = await translation.listSources({ status: "untranslated", groupKey: "site.progress", page: 1, pageSize: 20 });
      assert.deepEqual(behind.items.map((item) => item.key), ["test.translation.progress"]);
      const expired = await translation.listSources({ status: "expired", groupKey: "site.progress", page: 1, pageSize: 20 });
      assert.equal(expired.total, 1);
      assert.equal(expired.items[0]?.expired, 1);
      assert.equal(expired.items[0]?.translated, 2);
      assert.equal(expired.items[0]?.untranslated, 4);
      assert.equal(translationValidator.sources.parse({ status: ["expired"] }).status, "expired");
      assert.throws(() => translationValidator.sources.parse({ status: ["stale"] }));
      await assert.rejects(
        () => translation.submit("site.undeclared", "test.translation.undeclared", { title: "Outside" }),
        (error: unknown) => error instanceof TranslationValidationError,
      );
      assert.equal((await translation.progress()).undeclaredSources, 0);
      assert.equal(await translation.readSource("test.translation.undeclared"), undefined);
      await translation.setGroupLocales({ groupKey: "site.locale-self", sourceLocale: "en", locales: ["en", "zh-cn"] });
      await translation.submit("site.locale-self", "test.translation.self", { title: "Harbor" });
      const self = await translation.readSource("test.translation.self");
      assert.deepEqual(self?.locales.map((item) => item.locale), ["zh-cn"]);
      assert.equal(self?.targets, 1);
      assert.equal(self?.translated, 0);
      assert.equal(self?.expired, 0);
      assert.equal(self?.untranslated, 1);
      await translation.setGroupLocales({ groupKey: "site.default-only", sourceLocale: "en", locales: [] });
      await translation.submit("site.default-only", "test.translation.default-only", { title: "Only" });
      const onlyDefault = await translation.readSource("test.translation.default-only");
      assert.equal(onlyDefault?.targets, 0);
      assert.deepEqual(onlyDefault?.locales, []);
      const onlyListed = await translation.listSources({ groupKey: "site.default-only", page: 1, pageSize: 20 });
      assert.equal(onlyListed.total, 1);
      assert.equal(onlyListed.items[0]?.targets, 0);
      await translation.put({
        key: "test.translation.copied-key",
        locale: "zh-cn",
        value: { title: "\u6e2f\u6e7e" },
        origin: "translated",
        sourceChecksum: checksum,
      });
      const copied = await translation.get("test.translation.copied-key", "zh-cn");
      assert.equal(copied?.origin, "translated");
      assert.equal(copied?.sourceChecksum, checksum);
      await translation.put({
        key: "test.translation.legacy-copy",
        locale: "zh-cn",
        value: { title: "\u65e7" },
        sourceChecksum: checksum,
      });
      const legacy = await translation.get("test.translation.legacy-copy", "zh-cn");
      assert.equal(legacy?.origin, null);
      assert.equal(legacy?.sourceChecksum, checksum);
      await translation.clear({ key: "test.translation.progress" });
      assert.equal(await translation.get("test.translation.progress", "zh-cn"), undefined);
      assert.ok(await sqlite.prepare("select group_key from translation_groups where group_key = ?").bind("site.progress").first());
    } finally {
      sqlite.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("translates only after the agent succeeds and leaves a current translation in place", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-translation-recopy-"));
    const Sqlite = await loadSqliteConstructor();
    const sqlite = createSqliteDatabase(join(directory, "default.sqlite"), Sqlite);
    const messages: unknown[] = [];
    const queue = {
      async enqueue(input: { payload: unknown }) {
        messages.push(input.payload);
      },
    };
    const cache = await openCache({ CACHE_DIR: join(directory, "cache") });
    const translation = createTranslationService({ cache, database: sqlite, queue: queue as never });
    try {
      sqlite.execute(renderSqlSchema(applicationDatabaseSchema));
      const source = { title: "Harbor" };
      await declareGroup(translation, "site.site-1", ["zh-CN", "ja-JP"]);
      messages.length = 0;
      await translation.submit("site.site-1", "test.translation.value-1", source);
      const { runTranslateKey } = await import("@service/common/translation/run.ts");
      const opened = translateMessages(messages);
      assert.deepEqual(opened.map((message) => message.locale).sort(), ["ja-jp", "zh-cn"]);
      let prompt: { previous?: unknown; targetLocale?: string; value?: unknown } | undefined;
      await runTranslateKey(
        {
          database: sqlite,
          cache,
          translation,
          queue: queue as never,
          ai: {
            async run(input) {
              prompt = JSON.parse(input.prompt ?? "{}") as { previous?: unknown; targetLocale?: string; value?: unknown };
              return { text: "{}", json: { title: "\u6e2f\u6e7e" }, model: "gpt", finishReason: "stop", steps: [], usage: {} };
            },
          },
        },
        requiredPayload(opened.find((message) => message.locale === "zh-cn")),
      );
      assert.equal(prompt?.targetLocale, "zh-cn");
      assert.deepEqual(prompt?.value, source);
      assert.equal(prompt?.previous, undefined);
      const translated = await translation.get("test.translation.value-1", "zh-cn");
      assert.equal(translated?.origin, "translated");
      assert.deepEqual(translated?.value, { title: "\u6e2f\u6e7e" });
      assert.equal(translated?.sourceVersion, 1);
      await translation.put({
        key: "test.translation.value-1",
        locale: "ja-jp",
        value: { title: "\u7559\u4e0b" },
        origin: "translated",
      });
      const beforeManualRetry = messages.length;
      await translation.submit("site.site-1", "test.translation.value-1", source);
      assert.equal(messages.length, beforeManualRetry);
      let overwrite = false;
      await runTranslateKey(
        {
          database: sqlite,
          cache,
          translation,
          queue: queue as never,
          ai: {
            async run() {
              overwrite = true;
              return { text: "{}", json: { title: "\u8986\u76d6" }, model: "gpt", finishReason: "stop", steps: [], usage: {} };
            },
          },
        },
        requiredPayload(opened.find((message) => message.locale === "ja-jp")),
      );
      assert.equal(overwrite, false);
      assert.deepEqual((await translation.get("test.translation.value-1", "zh-cn"))?.value, { title: "\u6e2f\u6e7e" });
      assert.deepEqual((await translation.get("test.translation.value-1", "ja-jp"))?.value, { title: "\u7559\u4e0b" });
      await translation.put({
        key: "test.translation.value-1",
        locale: "ja-jp",
        value: { title: "\u672a\u6807" },
        sourceChecksum: translated?.sourceChecksum ?? "",
        sourceVersion: 1,
      });
      await translation.submit("site.site-1", "test.translation.value-1", source);
      assert.equal(translateMessages(messages).at(-1)?.locale, "ja-jp");
      assert.equal(translateMessages(messages).at(-1)?.version, 1);
      await assert.rejects(
        () => translation.put({
          key: "test.translation.value-1",
          locale: "zh-cn",
          value: source,
          // @ts-expect-error Runtime validation must reject an origin reserved for internal writes.
          origin: "copied",
        }),
        (error: unknown) => error instanceof TranslationValidationError,
      );
      assert.equal((await translation.get("test.translation.value-1", "zh-cn"))?.origin, "translated");
      assert.equal(
        (await sqlite.prepare("select version from translation_sources where key = ?").bind("test.translation.value-1").first<{ version: number }>())?.version,
        1,
      );
      await translation.put({
        key: "test.translation.value-1",
        locale: "ja-jp",
        value: { title: "\u7559\u4e0b" },
        origin: "translated",
      });
      const queued = messages.length;
      await translation.retry({ key: "test.translation.value-1", locale: "ja-jp" });
      await translation.retry({ key: "test.translation.missing" });
      assert.equal(messages.length, queued);
    } finally {
      sqlite.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("does not record a completion when the model result does not write", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-translation-commit-"));
    const Sqlite = await loadSqliteConstructor();
    const sqlite = createSqliteDatabase(join(directory, "default.sqlite"), Sqlite);
    const messages: unknown[] = [];
    const queue = { async enqueue(input: { payload: unknown }) { messages.push(input.payload); } };
    const cache = await openCache({ CACHE_DIR: join(directory, "cache") });
    const translation = createTranslationService({ cache, database: sqlite, queue: queue as never });
    const { runTranslateKey } = await import("@service/common/translation/run.ts");
    try {
      sqlite.execute(renderSqlSchema(applicationDatabaseSchema));
      await declareGroup(translation, "site.race", ["zh-CN", "ja-JP"]);
      messages.length = 0;
      await translation.submit("site.race", "test.translation.race", { title: "Harbor" });
      const opened = translateMessages(messages);
      await runTranslateKey({
        database: sqlite,
        cache,
        translation,
        queue: undefined as never,
        ai: { async run() { return { text: "{}", json: { title: "\u6e2f" }, model: "gpt", finishReason: "stop", steps: [], usage: {} }; } },
      }, requiredPayload(opened.find((message) => message.locale === "ja-jp")));
      assert.deepEqual((await translation.get("test.translation.race", "ja-jp"))?.value, { title: "\u6e2f" });
      assert.equal(await sqlite.prepare("select key from translation_effects where key = ? and locale = 'ja-jp'").bind("test.translation.race").first() == null, false);
      assert.equal(await workState(sqlite, "test.translation.race", "ja-jp"), undefined);

      await runTranslateKey({
        database: sqlite,
        cache,
        translation,
        queue: queue as never,
        ai: {
          async run() {
            await translation.put({ key: "test.translation.race", locale: "zh-cn", value: { title: "\u5148\u5199" }, origin: "translated" });
            await sqlite.prepare("delete from translation_effects where key = ? and locale = 'zh-cn'").bind("test.translation.race").run();
            return { text: "{}", json: { title: "\u6a21\u578b" }, model: "gpt", finishReason: "stop", steps: [], usage: {} };
          },
        },
      }, requiredPayload(opened.find((message) => message.locale === "zh-cn")));
      assert.deepEqual((await translation.get("test.translation.race", "zh-cn"))?.value, { title: "\u5148\u5199" });
      assert.equal(await sqlite.prepare("select key from translation_effects where key = ? and locale = 'zh-cn'").bind("test.translation.race").first(), null);
      assert.equal(await workState(sqlite, "test.translation.race", "zh-cn"), undefined);

      messages.length = 0;
      await translation.submit("site.race", "test.translation.lease", { title: "Pier" });
      const expiring = requiredPayload(translateMessages(messages).find((message) => message.locale === "zh-cn"));
      await runTranslateKey({
        database: sqlite,
        cache,
        translation,
        queue: queue as never,
        ai: {
          async run() {
            const elapsed = "2000-01-01T00:00:00.000Z";
            await sqlite.prepare("update translation_work set lease_until = ?, next_attempt_at = ? where key = ? and locale = 'zh-cn'")
              .bind(elapsed, elapsed, "test.translation.lease").run();
            return { text: "{}", json: { title: "\u8fc7\u671f" }, model: "gpt", finishReason: "stop", steps: [], usage: {} };
          },
        },
      }, expiring);
      assert.equal(await translation.get("test.translation.lease", "zh-cn"), undefined);
      assert.equal(await workState(sqlite, "test.translation.lease", "zh-cn"), "queued");
      const replacement = await workPayload(sqlite, expiring.key, expiring.locale);
      assert.notEqual(replacement.attemptId, expiring.attemptId);
      assert.deepEqual(translateMessages(messages).at(-1), replacement);
      assert.equal(await sqlite.prepare("select key from translation_effects where key = ? and locale = 'zh-cn'").bind("test.translation.lease").first(), null);

      const stopping = new AbortController();
      const pending = requiredPayload(translateMessages(messages).find((message) => message.locale === "ja-jp"));
      await runTranslateKey({ database: sqlite, cache, queue: queue as never, translation, ai: {
        async run() {
          stopping.abort();
          return { text: "{}", json: { title: "\u9014\u4e2d" }, model: "test", finishReason: "stop", steps: [], usage: {} };
        },
      } }, pending, stopping.signal);
      assert.equal(await workState(sqlite, pending.key, pending.locale), "queued");
      assert.equal(await translation.get(pending.key, pending.locale), undefined);
      const { reconcileTranslationWork } = await import("@service/common/translation/work.ts");
      assert.equal((await reconcileTranslationWork({ database: sqlite, queue: queue as never }, { key: pending.key, locale: pending.locale })).dispatched, 1);
      const resumed = await sqlite.prepare("select attempt_count from translation_work where key=? and locale=?").bind(pending.key, pending.locale).first<{ attempt_count: number }>();
      assert.equal(Number(resumed?.attempt_count), 1);
    } finally {
      sqlite.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("keeps removed languages, bounds retries, and retries a lost completion", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-translation-boundary-"));
    const Sqlite = await loadSqliteConstructor();
    const sqlite = createSqliteDatabase(join(directory, "default.sqlite"), Sqlite);
    const messages: unknown[] = [];
    const cacheWrites: { key: string; value: string }[] = [];
    const cache = {
      async get() { return null; },
      async put(key: string, value: string) { cacheWrites.push({ key, value }); },
      async delete() {},
      async getMany(keys: readonly string[]) { return keys.map(() => null); },
      async list() { return []; },
    };
    const queue = { async enqueue(input: { payload: unknown }) { messages.push(input.payload); } };
    const translation = createTranslationService({ cache, database: sqlite, queue: queue as never });
    const { runSyncGroup, runTranslateKey } = await import("@service/common/translation/run.ts");
    const { reconcileTranslationWork } = await import("@service/common/translation/work.ts");
    const { registerTranslationFollowUp } = await import("@service/common/translation/follow-up.ts");
    const { runTranslationMaintenance } = await import("@service/common/translation/service.ts");
    const { applyCmsTranslationRecord } = await import("@service/features/cms/background.ts");
    try {
      sqlite.execute(renderSqlSchema(applicationDatabaseSchema));
      await assert.rejects(
        () => translation.submit("site.bound", "test.translation.bound", { title: "Harbor" }),
        (error: unknown) => error instanceof TranslationValidationError,
      );
      await declareGroup(translation, "site.bound", ["zh-cn"]);
      messages.length = 0;
      await translation.submit("site.bound", "test.translation.bound", { title: "Harbor" }, [{ locale: "zh-cn", value: { title: "\u6e2f\u6e7e" } }]);
      assert.equal(translateMessages(messages).length, 0);
      assert.deepEqual((await translation.get("test.translation.bound", "zh-cn"))?.value, { title: "\u6e2f\u6e7e" });
      assert.equal((await translation.get("test.translation.bound", "zh-cn"))?.sourceVersion, 1);
      await translation.setGroupLocales({ groupKey: "site.bound", sourceLocale: "en", locales: [] });
      assert.deepEqual((await translation.get("test.translation.bound", "zh-cn"))?.value, { title: "\u6e2f\u6e7e" });
      messages.length = 0;
      await translation.setGroupLocales({ groupKey: "site.bound", sourceLocale: "en", locales: ["zh-cn"] });
      await runSyncGroup({ database: sqlite, queue: queue as never }, { groupKey: "site.bound" });
      assert.equal(translateMessages(messages).length, 0);
      await translation.setGroupLocales({ groupKey: "site.bound", sourceLocale: "en", locales: [] });
      messages.length = 0;
      await translation.submit("site.bound", "test.translation.bound", { title: "Pier" });
      assert.equal(translateMessages(messages).length, 0);
      await translation.setGroupLocales({ groupKey: "site.bound", sourceLocale: "en", locales: ["zh-cn"] });
      await runSyncGroup({ database: sqlite, queue: queue as never }, { groupKey: "site.bound" });
      assert.equal(translateMessages(messages).some((message) => message.key === "test.translation.bound" && message.locale === "zh-cn"), true);
      const retired = requiredPayload(translateMessages(messages).find(message => message.key === "test.translation.bound"));
      await translation.setGroupLocales({ groupKey: "site.bound", sourceLocale: "en", locales: [] });
      let modelCalls = 0;
      const retiredDependencies: Parameters<typeof runTranslateKey>[0] = { database: sqlite, cache, translation, queue: queue as never, ai: {
        async run() { modelCalls++; return { text: "{}", json: { title: "\u65e7\u4efb\u52a1" }, model: "test", finishReason: "stop" as const, steps: [], usage: {} }; },
      } };
      await runTranslateKey(retiredDependencies, retired);
      assert.equal(modelCalls, 0);
      assert.equal(await workState(sqlite, retired.key, retired.locale), undefined);
      assert.deepEqual((await translation.get(retired.key, retired.locale))?.value, { title: "\u6e2f\u6e7e" });
      await translation.setGroupLocales({ groupKey: "site.bound", sourceLocale: "en", locales: ["zh-cn"] });
      messages.length = 0;
      await runSyncGroup({ database: sqlite, queue: queue as never }, { groupKey: "site.bound" });
      const replacement = requiredPayload(translateMessages(messages).find(message => message.key === retired.key));
      assert.notEqual(replacement.attemptId, retired.attemptId);
      await Promise.all(["ja", "de"].map(locale => translation.setGroupLocales({
        groupKey: "site.concurrent-locales", sourceLocale: "en", locales: [locale],
      })));
      const concurrent = await sqlite.prepare("select locale from translation_group_locales where group_key=? and removed_at is null")
        .bind("site.concurrent-locales").all<{ locale: string }>();
      assert.equal(concurrent.results.length, 1);
      const beforeLocale = await sqlite.prepare("select source_json, version from translation_sources where key = ?").bind("test.translation.bound").first<{ source_json: string; version: number }>();
      await translation.setGroupLocales({ groupKey: "site.bound", sourceLocale: "zh-cn", locales: ["en"] });
      const shifted = await translation.readSource("test.translation.bound");
      assert.equal(shifted?.sourceLocale, "en");
      assert.equal(shifted?.locales.some((locale) => locale.locale === "en"), true);
      messages.length = 0;
      await runSyncGroup({ database: sqlite, queue: queue as never }, { groupKey: "site.bound" });
      const afterLocale = await sqlite.prepare("select source_locale, source_json, version from translation_sources where key = ?").bind("test.translation.bound").first<{ source_locale: string; source_json: string; version: number }>();
      assert.equal(afterLocale?.source_locale, "zh-cn");
      assert.equal(afterLocale?.source_json, beforeLocale?.source_json);
      assert.equal(Number(afterLocale?.version), Number(beforeLocale?.version) + 1);
      assert.equal(translateMessages(messages).some((message) => message.locale === "en"), true);
      await translation.setGroupLocales({ groupKey: "site.bound", sourceLocale: "en", locales: ["zh-cn"] });
      await translation.submit("site.bound", "test.translation.same", { title: "Harbor" });
      const sameBefore = await sqlite.prepare("select source_json, version from translation_sources where key = ?").bind("test.translation.same").first<{ source_json: string; version: number }>();
      await translation.setGroupLocales({ groupKey: "site.bound", sourceLocale: "de", locales: ["fr"] });
      await translation.submit("site.bound", "test.translation.same", { title: "Harbor" });
      const sameAfter = await sqlite.prepare("select source_locale, source_json, version from translation_sources where key = ?").bind("test.translation.same").first<{ source_locale: string; source_json: string; version: number }>();
      assert.equal(sameAfter?.source_locale, "de");
      assert.equal(sameAfter?.source_json, sameBefore?.source_json);
      assert.equal(Number(sameAfter?.version), Number(sameBefore?.version) + 1);
      await translation.setGroupLocales({ groupKey: "site.bound", sourceLocale: "en", locales: ["zh-cn"] });

      messages.length = 0;
      await translation.submit("site.bound", "test.translation.live", { title: "Harbor" });
      const live = requiredPayload(translateMessages(messages)[0]);
      const dependencies = { database: sqlite, cache, translation, queue: queue as never };
      await runTranslateKey({
        ...dependencies,
        ai: {
          async run() {
            await translation.setGroupLocales({ groupKey: "site.bound", sourceLocale: "en", locales: [] });
            return { text: "{}", json: { title: "\u7559\u4e0b" }, model: "gpt", finishReason: "stop", steps: [], usage: {} };
          },
        },
      }, live);
      assert.deepEqual((await translation.get("test.translation.live", "zh-cn"))?.value, { title: "\u7559\u4e0b" });
      assert.equal(
        (await sqlite.prepare("select removed_at from translation_group_locales where group_key = ? and locale = 'zh-cn'").bind("site.bound").first<{ removed_at: string | null }>())?.removed_at == null,
        false,
      );
      await translation.setGroupLocales({ groupKey: "site.bound", sourceLocale: "en", locales: ["zh-cn"] });
      assert.equal(await workState(sqlite, "test.translation.live", "zh-cn"), undefined);
      messages.length = 0;
      await translation.submit("site.bound", "test.translation.old-source", { title: "Old source" });
      const oldSource = requiredPayload(translateMessages(messages).find(message => message.key === "test.translation.old-source"));
      await runTranslateKey({ ...dependencies, ai: { async run() {
        await translation.setGroupLocales({ groupKey: "site.bound", sourceLocale: "de", locales: ["zh-cn"] });
        return { text: "{}", json: { title: "\u4e0d\u5e94\u5199\u5165" }, model: "test", finishReason: "stop", steps: [], usage: {} };
      } } }, oldSource);
      assert.equal(await translation.get(oldSource.key, oldSource.locale), undefined);
      await translation.setGroupLocales({ groupKey: "site.bound", sourceLocale: "en", locales: ["zh-cn"] });
      await translation.submit("site.bound", "test.translation.live", { title: "Pier" });
      await sqlite.prepare("update translation_group_locales set removed_at = ? where group_key = ? and locale = 'zh-cn'")
        .bind(new Date(Date.now() - 8 * 24 * 60 * 60_000).toISOString(), "site.bound").run();
      const ownerId = "11111111-1111-4111-8111-111111111111";
      await translation.submit("site.bound", `cms.field.owner.siteModuleEntry.${ownerId}`, { title: "Harbor" });
      await translation.put({
        key: `cms.field.owner.siteModuleEntry.${ownerId}`,
        locale: "zh-cn",
        value: { title: "\u6e2f\u6e7e" },
        origin: "translated",
        sourceVersion: 1,
      });
      const beforePurge = cacheWrites.length;
      let purgedPages = 0;
      registerTranslationRecordsChanged(async (database) => {
        if (database === sqlite) purgedPages += 1;
      });
      await runTranslationMaintenance({ database: sqlite, cache, queue: queue as never });
      assert.equal(purgedPages, 1);
      assert.equal(await translation.get(`cms.field.owner.siteModuleEntry.${ownerId}`, "zh-cn"), undefined);
      assert.ok(cacheWrites.length > beforePurge);
      const removal = messages.find((message) => message && typeof message === "object" && "removed" in message && message.removed === true) as { key: string; locale: string; revision: number; removed: true } | undefined;
      assert.equal(removal?.locale, "zh-cn");
      assert.ok(removal);
      await applyCmsTranslationRecord(sqlite, translation, removal);
      await translation.clear({ key: "test.translation.live" });
      assert.equal(await sqlite.prepare("select key from translation_work where key = ?").bind("test.translation.live").first(), null);

      await translation.setGroupLocales({ groupKey: "site.bound", sourceLocale: "en", locales: ["fr"] });
      messages.length = 0;
      await translation.submit("site.bound", "test.translation.retry", { title: "Harbor" });
      for (let attempt = 1; attempt <= 4; attempt += 1) {
        const payload = requiredPayload(translateMessages(messages).at(-1));
        await runTranslateKey({ ...dependencies, ai: { async run() { throw new Error("Temporary model failure"); } } }, payload);
        assert.equal(await workState(sqlite, "test.translation.retry", "fr"), attempt === 4 ? "failed" : "retry_wait");
        if (attempt === 4) break;
        await sqlite.prepare("update translation_work set next_attempt_at = ? where key = ? and locale = 'fr'")
          .bind("2000-01-01T00:00:00.000Z", "test.translation.retry").run();
        await reconcileTranslationWork({ database: sqlite, queue: queue as never }, { key: "test.translation.retry", locale: "fr" });
      }
      const failedCount = messages.length;
      await reconcileTranslationWork({ database: sqlite, queue: queue as never }, { key: "test.translation.retry", locale: "fr" });
      assert.equal(messages.length, failedCount);
      await translation.retry({ all: true });
      assert.equal(Number((await sqlite.prepare("select attempt_count from translation_work where key = ? and locale = 'fr'").bind("test.translation.retry").first<{ attempt_count: number }>())?.attempt_count), 1);
      await runTranslateKey(dependencies, requiredPayload(translateMessages(messages).at(-1)));
      await sqlite.prepare("update translation_work set state = 'failed', next_attempt_at = ? where key = ? and locale = 'fr'")
        .bind("2000-01-01T00:00:00.000Z", "test.translation.retry").run();
      await translation.submit("site.bound", "test.translation.retry", { title: "Pier" });
      assert.equal(Number((await sqlite.prepare("select attempt_count, source_version from translation_work where key = ? and locale = 'fr'").bind("test.translation.retry").first<{ attempt_count: number; source_version: number }>())?.attempt_count), 1);

      const down = { async enqueue() { throw new Error("queue down"); } };
      const blocked = createTranslationService({ cache, database: sqlite, queue: down as never });
      await blocked.setGroupLocales({ groupKey: "site.queue", sourceLocale: "en", locales: ["de"] });
      const inflightBefore = await countTranslationModelInFlight(sqlite, new Date().toISOString());
      await blocked.submit("site.queue", "test.translation.queue", { title: "Harbor" });
      const queuedWork = await sqlite.prepare("select state, attempt_count, last_error from translation_work where key = ? and locale = 'de'").bind("test.translation.queue").first<{ state: string; attempt_count: number; last_error: string | null }>();
      assert.equal(queuedWork?.state, "queued");
      assert.equal(Number(queuedWork?.attempt_count), 1);
      assert.match(queuedWork?.last_error ?? "", /queue down/);
      assert.equal(await countTranslationModelInFlight(sqlite, new Date().toISOString()), inflightBefore);
      await sqlite.prepare("update translation_work set next_attempt_at = ? where key = ? and locale = 'de'").bind("2000-01-01T00:00:00.000Z", "test.translation.queue").run();
      await reconcileTranslationWork({ database: sqlite, queue: down as never }, { key: "test.translation.queue", locale: "de" });
      const stillQueued = await sqlite.prepare("select state, attempt_count from translation_work where key = ? and locale = 'de'").bind("test.translation.queue").first<{ state: string; attempt_count: number }>();
      assert.equal(stillQueued?.state, "queued");
      assert.equal(Number(stillQueued?.attempt_count), 1);

      let projections = 0;
      registerTranslationFollowUp(async (_queue, key) => {
        if (key !== "test.translation.effect") return;
        projections += 1;
        if (projections === 1) throw new Error("projection down");
      });
      await translation.setGroupLocales({ groupKey: "site.effect", sourceLocale: "en", locales: ["de"] });
      await translation.submit("site.effect", "test.translation.effect", { title: "Harbor" }, [{ locale: "de", value: { title: "Hafen" } }]);
      assert.equal(await sqlite.prepare("select key from translation_effects where key = ?").bind("test.translation.effect").first() == null, false);
      await runTranslationMaintenance({ database: sqlite, cache, queue: queue as never });
      assert.equal(projections, 2);
      assert.equal(await sqlite.prepare("select key from translation_effects where key = ?").bind("test.translation.effect").first(), null);
    } finally {
      sqlite.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("keeps translation jobs within the in-flight limit and still claims an expired window", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-translation-inflight-"));
    const Sqlite = await loadSqliteConstructor();
    const sqlite = createSqliteDatabase(join(directory, "default.sqlite"), Sqlite);
    const cache = {
      async get() { return null; },
      async put() {},
      async delete() {},
      async getMany(keys: readonly string[]) { return keys.map(() => null); },
      async list() { return []; },
    };
    const messages: unknown[] = [];
    const queue = { async enqueue(input: { payload: unknown }) { messages.push(input.payload); } };
    const database: Database = {
      prepare(sql) {
        if (sql.startsWith("insert into translation_work")) {
          const mysql = translateSqliteSubsetSqlForMysql(sql);
          assert.doesNotMatch(mysql.split(/on duplicate key update/i)[1] ?? "", /\bwhere\b/i);
        }
        return sqlite.prepare(sql);
      },
      batch(statements) { return sqlite.batch(statements); },
    };
    const translation = createTranslationService({ cache, database, queue: queue as never });
    const { runTranslateKey } = await import("@service/common/translation/run.ts");
    const { translationSettings } = await import("@service/common/translation/settings.ts");
    try {
      sqlite.execute(renderSqlSchema(applicationDatabaseSchema));
      const limit = translationSettings().inFlightLimit;
      await declareGroup(translation, "site.cap", ["zh-cn"]);
      await Promise.all(Array.from({ length: limit + 2 }, (_, index) =>
        translation.submit("site.cap", `test.translation.cap-${index}`, { title: `Title ${index}` })));
      const queued = translateMessages(messages);
      assert.equal(queued.length, limit);
      const waiting = await sqlite.prepare(
        "select count(*) as waiting from translation_work where state = 'queued' and next_attempt_at <= ?",
      ).bind(new Date().toISOString()).first<{ waiting: number }>();
      assert.equal(Number(waiting?.waiting), 2);
      const expired = queued[0];
      assert.ok(expired);
      await sqlite.prepare("update translation_work set next_attempt_at = ? where attempt_id = ?")
        .bind("2000-01-01T00:00:00.000Z", expired.attemptId).run();
      await runTranslateKey({
        database: sqlite,
        cache,
        translation,
        queue: queue as never,
        ai: {
          async run() {
            return { text: "{}", json: { title: "\u8bd1" }, model: "gpt", finishReason: "stop", steps: [], usage: {} };
          },
        },
      }, expired);
      assert.equal((await translation.get(expired.key, "zh-cn"))?.origin, "translated");
      assert.equal(translateMessages(messages).length, limit + 1);
    } finally {
      sqlite.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("requeues translation work after its lease expires", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-translation-lease-window-"));
    const Sqlite = await loadSqliteConstructor();
    const sqlite = createSqliteDatabase(join(directory, "default.sqlite"), Sqlite);
    const cache = {
      async get() { return null; },
      async put() {},
      async delete() {},
      async getMany(keys: readonly string[]) { return keys.map(() => null); },
      async list() { return []; },
    };
    const messages: unknown[] = [];
    const queue = { async enqueue(input: { payload: unknown }) { messages.push(input.payload); } };
    const translation = createTranslationService({ cache, database: sqlite, queue: queue as never });
    const { reconcileTranslationWork } = await import("@service/common/translation/work.ts");
    const { translationSettings } = await import("@service/common/translation/settings.ts");
    try {
      sqlite.execute(renderSqlSchema(applicationDatabaseSchema));
      const limit = translationSettings().inFlightLimit;
      await declareGroup(translation, "site.lease", ["zh-cn"]);
      for (let index = 0; index < limit; index += 1) {
        await translation.submit("site.lease", `test.translation.lease-window-${index}`, { title: `Title ${index}` });
      }
      assert.equal(translateMessages(messages).length, limit);
      const expired = "2000-01-01T00:00:00.000Z";
      await sqlite.prepare("update translation_work set state = 'running', lease_until = ?, next_attempt_at = ?").bind(expired, expired).run();
      await reconcileTranslationWork({ database: sqlite, queue: queue as never });
      assert.equal(translateMessages(messages).length, limit * 2);
      const revived = await sqlite.prepare(
        "select count(*) as revived from translation_work where state = 'queued' and next_attempt_at > ? and attempt_count = 2",
      ).bind(new Date().toISOString()).first<{ revived: number }>();
      assert.equal(Number(revived?.revived), limit);
      await sqlite.prepare("update translation_work set state='running', attempt_count=?, lease_until=?, next_attempt_at=?")
        .bind(translationSettings().maxRetries + 1, expired, expired).run();
      await reconcileTranslationWork({ database: sqlite, queue: queue as never });
      assert.equal(translateMessages(messages).length, limit * 2);
      const stopped = await sqlite.prepare("select count(*) as total from translation_work where state='failed' and last_error like '%lease expired%'").first<{ total: number }>();
      assert.equal(Number(stopped?.total), limit);
    } finally {
      sqlite.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("keeps the replacement effect when an older delivery completes or fails after lease expiry", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-translation-effect-lease-"));
    const sqlite = createSqliteDatabase(join(directory, "default.sqlite"), await loadSqliteConstructor());
    const cache = await openCache({ CACHE_DIR: join(directory, "cache") });
    try {
      sqlite.execute(renderSqlSchema(applicationDatabaseSchema));
      await import("@service/features/cms/background.ts");
      const { drainTranslationEffects, completeTranslationEffect } = await import("@service/common/translation/service.ts");
      const key = "cms.field.owner.siteModule.effect-lease";
      const ids: string[] = [];
      const replacement = { async enqueue(input: { payload: { claimId: string } }) { ids.push(input.payload.claimId); } };
      await sqlite.prepare("insert into translation_effects (key, locale, revision, removed, updated_at) values (?, 'ja', 1, 0, 'now')").bind(key).run();
      const delayed = { async enqueue(input: { payload: { claimId: string } }) {
        ids.push(input.payload.claimId);
        await sqlite.prepare("update translation_effects set claimed_until = '2000-01-01' where key=?").bind(key).run();
        await drainTranslationEffects(sqlite, replacement as never, 1, cache);
        throw new Error("Late transport failure");
      } };
      await drainTranslationEffects(sqlite, delayed as never, 1, cache);
      assert.equal(ids.length, 2);
      assert.notEqual(ids[0], ids[1]);
      await completeTranslationEffect(sqlite, key, "ja", 1, ids[0]!);
      const pending = await sqlite.prepare("select claim_id, claimed_until from translation_effects where key=?").bind(key).first<{ claim_id: string; claimed_until: string }>();
      assert.equal(pending?.claim_id, ids[1]);
      assert.ok(Date.parse(pending!.claimed_until) > Date.now());
      await completeTranslationEffect(sqlite, key, "ja", 1, ids[1]!);
      assert.equal(await sqlite.prepare("select key from translation_effects where key=?").bind(key).first(), null);
    } finally {
      sqlite.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("drains only one in-flight window of translation effects onto the queue", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-translation-effect-window-"));
    const Sqlite = await loadSqliteConstructor();
    const sqlite = createSqliteDatabase(join(directory, "default.sqlite"), Sqlite);
    const cache = await openCache({ CACHE_DIR: join(directory, "cache") });
    const messages: { key: string; claimId: string }[] = [];
    const queue = {
      async enqueue(input: { payload: { key: string; claimId: string } }) {
        messages.push(input.payload);
      },
    };
    try {
      sqlite.execute(renderSqlSchema(applicationDatabaseSchema));
      await import("@service/features/cms/background.ts");
      const { drainTranslationEffects } = await import("@service/common/translation/service.ts");
      const { translationSettings } = await import("@service/common/translation/settings.ts");
      const limit = translationSettings().inFlightLimit;
      const total = limit + 3;
      for (let index = 0; index < total; index += 1) {
        const at = new Date(Date.UTC(2000, 0, 1, 0, 0, index)).toISOString();
        await sqlite.prepare(
          "insert into translation_effects (key, locale, revision, removed, updated_at) values (?, 'zh-cn', 1, 0, ?)",
        ).bind(`cms.field.owner.siteModule.effect-${index}`, at).run();
      }
      await drainTranslationEffects(sqlite, queue as never, translationSettings().scanLimit, cache);
      assert.equal(messages.length, limit);
      assert.deepEqual(messages.map((message) => message.key), Array.from({ length: limit }, (_, index) => `cms.field.owner.siteModule.effect-${index}`));
      const claimed = await sqlite.prepare(
        "select count(*) as claimed from translation_effects where claimed_until > ?",
      ).bind(new Date().toISOString()).first<{ claimed: number }>();
      const due = await sqlite.prepare(
        "select count(*) as due from translation_effects where claimed_until is null",
      ).first<{ due: number }>();
      assert.equal(Number(claimed?.claimed), limit);
      assert.equal(Number(due?.due), total - limit);
      await drainTranslationEffects(sqlite, queue as never, translationSettings().scanLimit, cache);
      assert.equal(messages.length, limit);
      const { completeTranslationEffect } = await import("@service/common/translation/effect.ts");
      await sqlite.prepare(
        "update translation_effects set revision = 2 where key = ? and locale = 'zh-cn'",
      ).bind("cms.field.owner.siteModule.effect-0").run();
      await completeTranslationEffect(sqlite, "cms.field.owner.siteModule.effect-0", "zh-cn", 1, messages[0]!.claimId);
      await drainTranslationEffects(sqlite, queue as never, translationSettings().scanLimit, cache);
      assert.equal(messages.length, limit);
      await completeTranslationEffect(sqlite, "cms.field.owner.siteModule.effect-0", "zh-cn", 2, messages[0]!.claimId);
      await drainTranslationEffects(sqlite, queue as never, translationSettings().scanLimit, cache);
      assert.equal(messages.length, limit + 1);
      assert.equal(messages.at(-1)?.key, `cms.field.owner.siteModule.effect-${limit}`);
    } finally {
      sqlite.close();
      await rm(directory, { recursive: true, force: true });
    }
  });
});

type TranslatePayload = Readonly<{
  groupKey: string;
  key: string;
  version: number;
  locale: string;
  attemptId: string;
}>;

function translateMessages(messages: readonly unknown[]) {
  return messages.filter((message): message is TranslatePayload => {
    if (!message || typeof message !== "object") return false;
    const item = message as TranslatePayload;
    return typeof item.attemptId === "string" && typeof item.locale === "string" && typeof item.groupKey === "string";
  });
}

function requiredPayload(payload: TranslatePayload | undefined) {
  if (!payload?.attemptId) throw new Error("Translation payload is missing");
  return payload;
}

async function declareGroup(
  translation: { setGroupLocales(input: { groupKey: string; sourceLocale: string; locales: readonly string[] }): Promise<unknown> },
  groupKey: string,
  locales: readonly string[],
) {
  await translation.setGroupLocales({ groupKey, sourceLocale: "en", locales });
}

async function workPayload(database: Database, key: string, locale: string) {
  const row = await database.prepare(
    "select group_key as groupKey, source_version as version, attempt_id as attemptId from translation_work where key = ? collate binary and locale = ? collate binary",
  ).bind(key, locale).first<{ groupKey: string; version: number; attemptId: string }>();
  if (!row?.attemptId || !row.groupKey) throw new Error(`Translation work for ${key}/${locale} is missing`);
  return { groupKey: row.groupKey, key, version: Number(row.version), locale, attemptId: row.attemptId };
}

async function workState(database: Database, key: string, locale: string) {
  const row = await database.prepare("select state from translation_work where key = ? collate binary and locale = ? collate binary")
    .bind(key, locale).first<{ state: string }>();
  return row?.state;
}

async function openTranslation(directory: string, database: Database) {
  const cache = await openCache({ CACHE_DIR: join(directory, "cache") });
  return { cache, translation: createTranslationService({ cache, database }) };
}

function trackDatabase(database: Database, count: () => void): Database {
  return {
    prepare(query) {
      count();
      return database.prepare(query);
    },
    batch(statements) {
      count();
      return database.batch(statements);
    },
  };
}

function raceSourceChecksum(database: Database, key: string, preserveChecksum = false): Database {
  let raced = false;
  return {
    prepare(query) {
      const statement = database.prepare(query);
      if (!matchesQueryPrefix(query, "update translation_sources set group_key = ?, source_locale = ?, source_json = ?")) return statement;
      return {
        bind(...values: unknown[]) {
          const bound = statement.bind(...values);
          return {
            first: () => bound.first(),
            all: () => bound.all(),
            run: async () => {
              if (!raced) {
                raced = true;
                if (preserveChecksum) await database.prepare("update translation_sources set version=version+1 where key=?").bind(key).run();
                else await database
                  .prepare("update translation_sources set source_json = ?, checksum = ?, version = version + 1 where key = ?")
                  .bind(JSON.stringify({ title: "Other" }), "c".repeat(64), key)
                  .run();
              }
              return bound.run();
            },
          };
        },
      } as DatabaseStatement;
    },
    batch(statements) {
      return database.batch(statements);
    },
  };
}

function failFirstInsert(database: Database): Database {
  let failed = false;
  return {
    prepare(query) {
      const statement = database.prepare(query);
      if (!query.startsWith("insert into translation_sources")) return statement;
      return {
        bind(...values: unknown[]) {
          const bound = statement.bind(...values);
          return {
            first: () => bound.first(),
            all: () => bound.all(),
            run: async () => {
              if (!failed) {
                failed = true;
                throw new DatabaseConstraintError("unique", "translation_sources", ["key"]);
              }
              return bound.run();
            },
          };
        },
      } as DatabaseStatement;
    },
    batch(statements) {
      return database.batch(statements);
    },
  };
}

function holdFirstRead(database: Database) {
  let trap: Promise<void> | undefined;
  let release = () => {};
  let opened = () => {};
  const gate = {
    opened: Promise.resolve(),
    database: {
      prepare(query: string) {
        const statement = database.prepare(query);
        return {
          ...statement,
          bind(...values: unknown[]) {
            const bound = statement.bind(...values);
            const read = bound.first.bind(bound);
            bound.first = async <T>() => {
              const row = await read<T>();
              const waiting = trap;
              if (waiting) {
                trap = undefined;
                opened();
                await waiting;
              }
              return row;
            };
            return bound;
          },
        };
      },
      batch(statements: readonly DatabaseStatement[]) {
        return database.batch(statements);
      },
    } satisfies Database,
    arm() {
      gate.opened = new Promise((resolve) => {
        opened = resolve;
      });
      trap = new Promise((resolve) => {
        release = resolve;
      });
    },
    release() {
      release();
    },
  };
  return gate;
}

it("resumes CMS translation after AI is re-enabled without charging failed availability checks", async () => {
  const directory = await mkdtemp(join(tmpdir(), "sitenera-translation-ai-recovery-"));
  const database = createSqliteDatabase(":memory:", await loadSqliteConstructor());
  const cache = await openCache({ CACHE_DIR: join(directory, "cache") });
  const messages: unknown[] = [];
  const queue = { async enqueue(input: { payload: unknown }) { messages.push(input.payload); } } as never;
  const translation = createTranslationService({ database, cache, queue });
  const { runTranslateKey } = await import("@service/common/translation/run.ts");
  const { reconcileTranslationWork } = await import("@service/common/translation/work.ts");
  const { AIAgentDisabledError, AINotConfiguredError, AIProviderDisabledError } = await import("@service/common/ai/service.ts");
  const key = "cms.layout.site.ai-recovery";
  const readWork = () => database.prepare("select state,attempt_count,next_attempt_at,lease_until,last_error from translation_work where key=?").bind(key)
    .first<{ state: string; attempt_count: number; next_attempt_at: string; lease_until: string | null; last_error: string }>();
  const payload = () => requiredPayload(translateMessages(messages).filter(message => message.key === key).at(-1));
  try {
    database.execute(renderSqlSchema(applicationDatabaseSchema));
    await declareGroup(translation, "site", ["fr"]);
    await translation.submit("site", key, { title: "Harbor" });
    const dependencies = { database, cache, queue, translation };
    await runTranslateKey({ ...dependencies, ai: { async run() { throw new Error("Temporary model failure"); } } }, payload());
    const failure = await readWork();
    assert.equal(failure?.state, "retry_wait");
    await reconcileTranslationWork(dependencies, { now: failure!.next_attempt_at });
    assert.equal((await readWork())?.attempt_count, 2);
    const coolingDown = "cms.layout.site.model-cooldown";
    await translation.submit("site", coolingDown, { title: "Another port" });
    const coolingJob = requiredPayload(translateMessages(messages).find(message => message.key === coolingDown));
    await runTranslateKey({ ...dependencies, ai: { async run() { throw new Error("Temporary model failure"); } } }, coolingJob);
    const readCooldown = () => database.prepare("select state,next_attempt_at from translation_work where key=?").bind(coolingDown).first();
    const cooldown = await readCooldown();
    const outages = [
      new AIProviderDisabledError("default"), new AIAgentDisabledError("translation.translate"), new AINotConfiguredError(),
      new AIProviderDisabledError("default"), new AIProviderDisabledError("default"),
    ];
    for (const [index, error] of outages.entries()) {
      const attempted = payload();
      const unavailable = { ...dependencies, ai: { async run() { throw error; } } };
      await runTranslateKey(unavailable, attempted);
      const waiting = await readWork();
      assert.equal(waiting?.state, "queued");
      assert.equal(waiting?.lease_until, null);
      assert.equal(waiting?.attempt_count, 2);
      assert.equal(waiting?.last_error, error.message);
      await runTranslateKey({ ...dependencies, ai: { async run() { assert.fail("A duplicate delivery ran before the next check"); } } }, attempted);
      assert.deepEqual(await readWork(), waiting);
      assert.equal((await reconcileTranslationWork(dependencies)).dispatched, 0);
      if (index === 0) {
        assert.equal((await translation.retry({ all: true })).dispatched, 1);
        assert.deepEqual(await readCooldown(), cooldown);
      }
      else if (index === 1) assert.equal((await translation.retry({ key, locale: "fr" })).dispatched, 1);
      else await reconcileTranslationWork(dependencies, { now: waiting!.next_attempt_at });
      assert.notEqual(payload().attemptId, attempted.attemptId);
      assert.equal((await readWork())?.attempt_count, 2);
    }
    await runTranslateKey({ ...dependencies, ai: {
      async run() {
        return { text: "{}", json: { title: "Port" }, model: "test", finishReason: "stop" as const, steps: [], usage: {} };
      },
    } }, payload());
    assert.deepEqual((await translation.get(key, "fr"))?.value, { title: "Port" });
    assert.equal(await readWork(), null);

    const stopped = "cms.layout.site.operator-stopped";
    await translation.submit("site", key, { title: "Updated port" });
    await translation.submit("site", stopped, { title: "Private port" });
    await database.prepare("update translation_work set state='failed',last_error=? where key=?")
      .bind("AI provider is disabled: default", key).run();
    await database.prepare("update translation_work set state='failed',last_error=? where key=?")
      .bind("Stopped by operator", stopped).run();
    const previousAttempt = payload().attemptId;
    await reconcileTranslationWork(dependencies);
    assert.notEqual(payload().attemptId, previousAttempt);
    assert.equal((await readWork())?.attempt_count, 1);
    assert.equal(await workState(database, stopped, "fr"), "failed");
  } finally {
    database.close();
    await rm(directory, { recursive: true, force: true });
  }
});

it("does not drain the pending CMS catalog through a disabled AI provider", async () => {
  const directory = await mkdtemp(join(tmpdir(), "sitenera-translation-ai-backlog-"));
  const database = createSqliteDatabase(":memory:", await loadSqliteConstructor());
  const cache = await openCache({ CACHE_DIR: join(directory, "cache") });
  const messages: unknown[] = [];
  const queue = { async enqueue(input: { payload: unknown }) { messages.push(input.payload); } } as never;
  const translation = createTranslationService({ database, cache, queue });
  const { runTranslateKey } = await import("@service/common/translation/run.ts");
  const { translationSettings } = await import("@service/common/translation/settings.ts");
  const { AIProviderDisabledError } = await import("@service/common/ai/service.ts");
  try {
    database.execute(renderSqlSchema(applicationDatabaseSchema));
    await declareGroup(translation, "site", ["fr"]);
    const limit = translationSettings().inFlightLimit;
    for (let index = 0; index <= limit; index += 1) {
      await translation.submit("site", `cms.layout.site.backlog-${index}`, { title: "Harbor" });
    }
    const initial = translateMessages(messages);
    assert.equal(initial.length, limit);
    const first = requiredPayload(initial[0]);
    await runTranslateKey({ database, cache, queue, translation, ai: {
      async run() { throw new AIProviderDisabledError("default"); },
    } }, first);
    assert.equal(translateMessages(messages).length, limit);
    await runTranslateKey({ database, cache, queue, translation, ai: {
      async run() {
        return { text: "{}", json: { title: "Port" }, model: "test", finishReason: "stop" as const, steps: [], usage: {} };
      },
    } }, requiredPayload(initial[1]));
    assert.equal(translateMessages(messages).length, limit + 1);

  } finally {
    database.close();
    await rm(directory, { recursive: true, force: true });
  }
});

it("persists generic source intents with business writes and rejects stale revisions and retirements", async () => {
  const directory = await mkdtemp(join(tmpdir(), "sitenera-source-intent-"));
  const database = createSqliteDatabase(":memory:", await loadSqliteConstructor());
  const cache = await openCache({ CACHE_DIR: join(directory, "cache") });
  const translation = createTranslationService({ database, cache });
  const key = "manual.document.example";
  const {
    prepareTranslationSourceIntent, prepareTranslationSourceRetirement,
    readTranslationSourceIntents, reconcileTranslationSourceIntents,
  } = await import("@service/common/translation/service.ts");
  const owner = { type: "document", id: "example" };
  const prepare = (revision: number, source?: string) => prepareTranslationSourceIntent(database, {
    groupKey: "manual", key, owner, revision, source,
  }, { condition: { sql: "changes()>0", values: [] } });
  const resolve = async (locator: typeof owner, revision: number) => {
    assert.deepEqual(locator, owner);
    const row = await database.prepare("select content from source_intent_test where revision=?")
      .bind(revision).first<{ content: string }>();
    return row?.content;
  };
  const reconciliation = { groupKey: "manual", resolve };
  try {
    database.execute(renderSqlSchema(translationTables));
    await declareGroup(translation, "manual", ["fr"]);
    database.execute("create table source_intent_test (revision integer primary key, content text not null)");
    await assert.rejects(database.batch([
      database.prepare("insert into source_intent_test values (1,'Old source')"),
      prepare(1),
      database.prepare("insert into source_intent_test values (1,'Conflict')"),
    ]));
    assert.equal((await readTranslationSourceIntents(database, [key])).has(key), false);
    assert.equal(await database.prepare("select revision from source_intent_test").first(), null);

    await database.batch([
      database.prepare("insert into source_intent_test values (2,'Current source')"),
      prepare(2),
    ]);
    await database.batch([
      database.prepare("insert into source_intent_test values (1,'Late source')"),
      prepare(1),
    ]);
    assert.deepEqual(await reconcileTranslationSourceIntents(database, translation, reconciliation), { failed: 0 });
    assert.equal((await translation.readSource(key))?.source, "Current source");

    await prepareTranslationSourceRetirement(database, "manual", key, 1).run();
    assert.equal((await readTranslationSourceIntents(database, [key])).get(key)?.state, "ready");
    await prepareTranslationSourceRetirement(database, "manual", key, 2).run();
    await reconcileTranslationSourceIntents(database, {
      ...translation,
      async clear(input, options) {
        await database.batch([
          database.prepare("insert into source_intent_test values (3,'Replacement source')"),
          prepare(3, "Replacement source"),
        ]);
        await translation.clear(input, options);
      },
    }, reconciliation);
    assert.equal((await translation.readSource(key))?.source, "Current source");
    assert.equal((await readTranslationSourceIntents(database, [key])).get(key)?.state, "pending");
    await reconcileTranslationSourceIntents(database, translation, reconciliation);
    assert.equal((await translation.readSource(key))?.source, "Replacement source");
    await prepareTranslationSourceRetirement(database, "manual", key, 3).run();
    await reconcileTranslationSourceIntents(database, translation, reconciliation);
    assert.equal(await translation.readSource(key), undefined);
    assert.equal((await readTranslationSourceIntents(database, [key])).has(key), false);

    await database.batch([
      database.prepare("insert into source_intent_test values (4,'Deleted owner')"),
      prepare(4, "Deleted owner"),
    ]);
    await database.prepare("delete from source_intent_test").run();
    const missingOwner = {
      ...reconciliation,
      ownerCondition: () => ({ sql: "exists (select 1 from source_intent_test)", values: [] }),
    };
    assert.deepEqual(await reconcileTranslationSourceIntents(database, translation, missingOwner), { failed: 0 });
    assert.equal(await translation.readSource(key), undefined);
    assert.equal((await readTranslationSourceIntents(database, [key])).has(key), false);
  } finally {
    database.close();
    await rm(directory, { recursive: true, force: true });
  }
});
