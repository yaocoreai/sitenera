import { markSnapshotWorkReplayed, rebuildPendingPageSnapshots } from "./page/snapshot-work.ts";
import { repairPageSnapshotInvalidation } from "./page/snapshot-recovery.ts";
import { reconcileStaticOverrideWork } from "./page/static-override-work.ts";
import { applyStaticOverrideWork } from "./page/publication.ts";
import { archiveHomepagePayloadJob, continueSiteHtmlPublication, enqueueHomepagePayloadArchive, enqueuePageHtmlPagination, enqueuePageHtmlWarm, enqueueSiteHtmlPublication, flushPageHtmlPublicationJob, flushSiteHtmlPublicationJob, pageHtmlWarmAddress, runHomepagePayloadArchive, runPageHtmlWarm, siteHtmlPublicationBatchSize, staticInventoryShard, warmPageHtmlJob } from "./page/html-warm.ts";
import { admitsStaticOriginRoute, automaticStaticOrigins, readStaticOriginRoutes, reconcileStaticOriginRoutes } from "./page/static-origin-routes.ts";
import type { Storage } from "../../common/storage/contracts.ts";
import { orm } from "@platform/database/builder.ts";
import { entryListSchedule, publishEntryLists } from "./entry/list-publication.ts";
import { recheckJob, recheckStep } from "./seo-audit/recheck.ts";
import { previewInspection } from "./seo-audit/preview.ts";
import { auditJob, auditStep } from "./seo-audit/work.ts";
import type { AI } from "../../common/ai/contracts.ts";
import type { Cache, Database } from "@platform/capability/contracts.ts";
import { defineBackgroundContribution } from "../../common/queue/service.ts";
import { defineJobHandler, defineScheduleHandler } from "../../common/queue/service.ts";
import { defineBackgroundHandlers } from "../../common/queue/service.ts";
import { defineJobModules, defineScheduleModules } from "../../common/queue/service.ts";
import type { Queue } from "../../common/queue/model/contracts.ts";
import type { BackgroundCapabilityAccess } from "../../common/queue/access.ts";
import type { Translation } from "../../common/translation/contracts.ts";
import type { ServiceConfiguration } from "../../common/app/context.ts";
import { translationLocaleGenerationKey } from "@platform/http/cache-control.ts";
import { invalidateTranslationLocales, isWarmHomepage, publicPageWarmTargets, rebuildPublicDocuments, refreshPublishedSeo, warmPageSnapshotTargets, warmPublishedPageSnapshots } from "./page/service.ts";
import { refreshEntryRecord } from "./page/record-cache.ts";
import { parseOwnerTranslationKey } from "./field/owner-translation.ts";
import { captureCmsTranslationRelease, completeTranslationEffect, createTranslationReleaseGeneration, drainTranslationEffects, hasPendingCmsTranslationPublicationEffects, readCmsTranslationPublicationLocales, registerTranslationFollowUp, registerTranslationRecordsChanged, registerTranslationRemoval } from "../../common/translation/service.ts";
import { translationSettings } from "../../common/translation/settings.ts";
import { cmsSeoFillPageJob, cmsSeoReconcileSchedule, cmsSeoSyncLocalesJob } from "./seo/jobs.ts";
import { runSeoFillPage, runSeoLocaleReconcile, runSeoSyncLocales } from "./seo/work.ts";
import { cmsFixedTranslationReconcileSchedule } from "./entry/fixed-jobs.ts";
import { markModuleTranslationDirty, reconcileFixedTranslations, syncFixedModuleTranslation } from "./entry/fixed-translation-sync.ts";
import { markEntityTranslationDirty, reconcileEntityTranslations, reopenSettledEntityTranslation, syncEntityEntryTranslation } from "./entry/entity-translation-sync.ts";
import { syncPaginationSource } from "./seo/pagination.ts";
import { syncSiteFieldsTranslation } from "./site/fields.ts";
import { cmsSiteLocaleCacheSchedule, cmsSiteTranslationSchedule, reconcileSiteLocaleCache, reconcileSiteTranslations } from "./site/translation-sync.ts";
import { reconcileCmsTranslationSources } from "./translation-sources.ts";
import { defineSchedule } from "../../common/schedule/service.ts";
import { readCurrentThemeTranslationCatalog } from "./sync/setting.ts";
import {
  cmsTranslationApplyRecordJob,
  publishTranslationReleaseJob,
  warmTranslatedHomepagesJob,
  type CmsTranslationApplyRecordPayload,
} from "./translation-job.ts";

export { cmsTranslationApplyRecordJob, type CmsTranslationApplyRecordPayload };

export async function applyCmsTranslationRecord(
  database: Database,
  translation: Translation,
  payload: CmsTranslationApplyRecordPayload,
  cache?: Cache,
) {
  const owner = parseOwnerTranslationKey(payload.key);
  if (!owner) return;
  if (owner.ownerType === "siteModuleEntry") {
    const entity = await markEntityTranslationDirty(database, owner.ownerId);
    if (entity) {
      try {
        await syncEntityEntryTranslation(database, translation, entity.moduleKey, owner.ownerId);
      } finally {
        if (cache) {
          try {
            await refreshEntryRecord(database, cache, owner.ownerId);
          } catch (error) {
            await reopenSettledEntityTranslation(database, entity.moduleKey, owner.ownerId);
            throw error;
          }
        }
      }
    }
  } else if (owner.ownerType === "siteModule" && await markModuleTranslationDirty(database, owner.ownerId)) {
    await syncFixedModuleTranslation(database, translation, owner.ownerId);
  }
}

const cmsContentTranslationSchedule = defineSchedule({
  key: "cms.content-translation.reconcile",
  revision: 1,
  cron: "* * * * *",
  replaySafety: "idempotent",
});

const publicPageSnapshotSchedule = defineSchedule({
  key: "cms.page-snapshots.warm", revision: 1, cron: "* * * * *", replaySafety: "idempotent",
});

const publicFileSchedule = defineSchedule({
  key: "cms.public-files.publish", revision: 1, cron: "* * * * *", replaySafety: "idempotent",
});

const pageHtmlCapabilities = ["cache", "database", "queue", "serviceConfiguration"] as const;

function createPageHtmlHandler(capabilities: BackgroundCapabilityAccess<(typeof pageHtmlCapabilities)[number]>) {
  const cache = capabilities.get("cache") as Cache;
  const configuration = capabilities.get("serviceConfiguration") as ServiceConfiguration;
  const origins = automaticStaticOrigins(configuration);
  return async (work: Parameters<typeof runPageHtmlWarm>[1], context: { signal: AbortSignal }) => {
    const origin = URL.parse(work.url)?.origin;
    const explicit = configuration.staticDocumentUrls?.includes(work.url);
    const automatic = origin !== undefined && origins.includes(origin);
    if (automatic && !explicit) {
      const database = capabilities.get("database") as Database;
      if (!await admitsStaticOriginRoute(database, cache, configuration, work.url)) return;
    }
    const queue = async () => capabilities.get("queue") as Queue;
    const nextPagination = async () => {
      if (work.version && work.pagination && work.pagination.page < work.pagination.last) {
        await enqueuePageHtmlPagination(await queue(), work, work.version, work.pagination.page + 1, work.pagination.last);
      }
    };
    const result = await runPageHtmlWarm(cache, work, configuration.allowedOrigins, context.signal, undefined,
      configuration.homepageWarmRequests, configuration.publishWarmedDocument, configuration.pageWarmRequests).catch(async error => {
      if (!context.signal.aborted) await nextPagination();
      throw error;
    });
    if (result === "superseded") {
      if (automatic || explicit) {
        await enqueuePageHtmlWarm(cache, queue, [{ url: work.url, locale: work.locale }], configuration.allowedOrigins);
      }
    } else if (result) {
      await enqueuePageHtmlPagination(await queue(), work, result.version, 2, result.last);
    } else {
      await nextPagination();
    }
  };
}

export const handlers = defineBackgroundHandlers([
  defineScheduleHandler(publicPageSnapshotSchedule, {
    required: ["database", "cache", "translation", "serviceConfiguration", "queue"],
    create(capabilities) {
      const database = capabilities.get("database") as Database;
      const cache = capabilities.get("cache") as Cache;
      const translation = capabilities.get("translation") as Translation;
      const configuration = capabilities.get("serviceConfiguration") as ServiceConfiguration;
      const queue = async () => capabilities.get("queue") as Queue;
      const enqueueWarmTargets = async (targets: readonly { url: string; locale: string }[]) => {
        await enqueuePageHtmlWarm(cache, queue, targets, configuration.allowedOrigins);
        if (configuration.archiveHomepageSnapshots) await enqueueHomepagePayloadArchive(cache, queue, targets, configuration.allowedOrigins);
      };
      return async () => {
        const failures: unknown[] = [];
        let discovered: readonly string[] = [];
        try {
          const result = await reconcileStaticOriginRoutes(database, cache, configuration);
          discovered = result.addresses;
          if (discovered.length && result.inventoryVersion !== undefined) {
            await enqueueSiteHtmlPublication(await queue(), undefined, result.inventoryVersion);
          }
        } catch (error) {
          failures.push(error);
        }
        if (configuration.retireObsoleteStaticDocument) {
          try {
            await reconcileStaticOverrideWork(database, cache, work => applyStaticOverrideWork(database, cache, configuration, queue, work));
          } catch (error) {
            failures.push(error);
          }
        }
        try {
          await rebuildPendingPageSnapshots(database, cache, async ({ pageId, locale, token, kind }, applied) => {
            const targets = await publicPageWarmTargets(database, undefined, { pageId, locale });
            if (!applied) {
              await repairPageSnapshotInvalidation(database, cache, pageId, locale, targets, kind);
              await markSnapshotWorkReplayed(cache, token);
            }
            await warmPageSnapshotTargets(database, cache, translation, targets, configuration.publicStorageBase);
            await enqueueWarmTargets(targets);
          });
        } catch (error) {
          failures.push(error);
        }
        try {
          await warmPublishedPageSnapshots(database, cache, translation, configuration.publicStorageBase,
            target => enqueueWarmTargets([target]), [...(configuration.staticDocumentUrls ?? []), ...discovered]);
        } catch (error) {
          failures.push(error);
        }
        if (failures.length) throw new AggregateError(failures, "Page snapshot publication failed");
      };
    },
  }),
  defineJobHandler(flushPageHtmlPublicationJob, {
    required: pageHtmlCapabilities,
    create: createPageHtmlHandler,
  }),
  defineJobHandler(flushSiteHtmlPublicationJob, {
    required: ["database", "cache", "queue", "serviceConfiguration"],
    create(capabilities) {
      const database = capabilities.get("database") as Database;
      const cache = capabilities.get("cache") as Cache;
      const queue = async () => capabilities.get("queue") as Queue;
      const configuration = capabilities.get("serviceConfiguration") as ServiceConfiguration;
      const { allowedOrigins, staticDocumentUrls } = configuration;
      const explicit = (staticDocumentUrls ?? []).flatMap(address => {
        const url = pageHtmlWarmAddress(address, allowedOrigins);
        return url ? [url.href] : [];
      });
      return async ({ moduleId, afterUrl, shard }, context) => {
        const discovered = afterUrl || moduleId || shard !== undefined ? await readStaticOriginRoutes(database, configuration)
          : (await reconcileStaticOriginRoutes(database, cache, configuration)).addresses;
        const addresses = [...new Set([...explicit, ...discovered])].sort();
        if (!addresses.length) return;
        const moduleTargets = moduleId ? await publicPageWarmTargets(database,
          [...new Set(addresses.map(address => new URL(address).hostname))], { moduleId, excludeOverrides: true }) : undefined;
        const moduleByAddress = moduleTargets && new Map(moduleTargets.map(target => [target.url, target]));
        const pending = addresses.filter(address => (!moduleByAddress || moduleByAddress.has(address)) &&
          (shard === undefined || staticInventoryShard(address) === shard));
        const start = afterUrl ? pending.findIndex(address => address > afterUrl) : 0;
        if (start < 0 || start >= pending.length) return;
        const end = start + siteHtmlPublicationBatchSize;
        const batch = pending.slice(start, end);
        const hosts = [...new Set(batch.map(address => new URL(address).hostname))];
        const targets = moduleByAddress ? batch.map(address => moduleByAddress.get(address)!)
          : await publicPageWarmTargets(database, hosts, { addresses: new Set(batch), excludeOverrides: true });
        await enqueuePageHtmlWarm(cache, queue, targets, allowedOrigins);
        if (end < pending.length) await continueSiteHtmlPublication(await queue(), context.jobId, batch.at(-1)!, moduleId, shard);
      };
    },
  }),
  defineJobHandler(warmPageHtmlJob, {
    required: pageHtmlCapabilities,
    create: createPageHtmlHandler,
  }),
  defineJobHandler(warmTranslatedHomepagesJob, {
    required: ["database", "cache", "queue", "serviceConfiguration"],
    create(capabilities) {
      const database = capabilities.get("database") as Database;
      const cache = capabilities.get("cache") as Cache;
      const queue = async () => capabilities.get("queue") as Queue;
      const configuration = capabilities.get("serviceConfiguration") as ServiceConfiguration;
      const { allowedOrigins, staticDocumentUrls } = configuration;
      return async ({ generation, locales }) => {
        if (!allowedOrigins.length) return;
        const current = await cache.getMany(locales.map(translationLocaleGenerationKey));
        const active = new Set(locales.filter((_, index) => current[index] === generation));
        if (!active.size) return;
        const staticUrls = new Set([...(staticDocumentUrls ?? []), ...await readStaticOriginRoutes(database, configuration)]);
        const hosts = [...new Set(allowedOrigins.map(origin => new URL(origin).hostname))];
        const targets = await publicPageWarmTargets(database, hosts, { homepageOnly: !staticUrls.size });
        await enqueuePageHtmlWarm(cache, queue, targets.filter(target =>
          active.has(target.locale) && (isWarmHomepage(target) || staticUrls.has(target.url))), allowedOrigins);
      };
    },
  }),
  defineJobHandler(publishTranslationReleaseJob, {
    required: ["database", "cache", "queue", "serviceConfiguration"],
    create(capabilities) {
      const database = capabilities.get("database") as Database;
      const cache = capabilities.get("cache") as Cache;
      const queue = async () => capabilities.get("queue") as Queue;
      const configuration = capabilities.get("serviceConfiguration") as ServiceConfiguration;
      const { allowedOrigins, publishTranslationRelease, staticDocumentUrls } = configuration;
      return async (candidate, context) => {
        if (!publishTranslationRelease) throw new Error("Translation release publication is not configured");
        const staticAddresses = new Set([...(staticDocumentUrls ?? []), ...await readStaticOriginRoutes(database, configuration)]);
        const hosts = [...new Set(allowedOrigins.map(origin => new URL(origin).hostname))];
        const generationKey = translationLocaleGenerationKey(candidate.locale);
        const active = staticAddresses.size && await cache.get(generationKey) === candidate.generation;
        if (!active) {
          if (await hasPendingCmsTranslationPublicationEffects(database, candidate.locale)) throw new Error("Translation effects are still pending");
          const targets = await publicPageWarmTargets(database, hosts, { homepageOnly: true, locale: candidate.locale });
          const addresses = [...new Set(targets.map(target => target.url).filter(url => allowedOrigins.includes(new URL(url).origin)))];
          if (!addresses.length) throw new Error("No public homepage can be prepared for this translation release");
          await captureCmsTranslationRelease(database, candidate.locale, candidate.generation);
          const result = await publishTranslationRelease(database, candidate, addresses, context.signal);
          if (result !== "published" || !staticAddresses.size) return;
        }
        const targets = await publicPageWarmTargets(database, hosts, { locale: candidate.locale, addresses: staticAddresses });
        if (targets.length && await cache.get(generationKey) === candidate.generation) {
          await enqueuePageHtmlWarm(cache, queue, targets, allowedOrigins, candidate.generation);
        }
      };
    },
  }),
  defineJobHandler(archiveHomepagePayloadJob, {
    required: ["database", "cache", "translation", "serviceConfiguration"],
    create(capabilities) {
      const database = capabilities.get("database") as Database;
      const cache = capabilities.get("cache") as Cache;
      const translation = capabilities.get("translation") as Translation;
      const configuration = capabilities.get("serviceConfiguration") as ServiceConfiguration;
      return async (work) => {
        if (!configuration.archiveHomepageSnapshots) return;
        await runHomepagePayloadArchive(cache, work, configuration.allowedOrigins, async target => {
          await warmPageSnapshotTargets(database, cache, translation, [target], configuration.publicStorageBase, undefined, true);
        });
      };
    },
  }),
  defineScheduleHandler(publicFileSchedule, {
    required: ["database", "storage", "cache", "serviceConfiguration"],
    create(capabilities) {
      const database = capabilities.get("database") as Database;
      const storage = capabilities.get("storage") as Storage;
      const configuration = capabilities.get("serviceConfiguration") as ServiceConfiguration;
      const cache = configuration.publishPublicFilesToCache ? capabilities.get("cache") as Cache : undefined;
      return () => rebuildPublicDocuments(database, storage, configuration.allowedOrigins, cache);
    },
  }),
  defineJobHandler(recheckJob, {
    required: ["database", "queue"],
    create(capabilities) {
      const db = capabilities.get("database") as Database;
      const queue = capabilities.get("queue") as Queue;
      return async (step, context) => {
        try { await recheckStep(db, queue, step, context.signal); }
        catch (error) {
          if (context.attempt >= recheckJob.maxAttempts) {
            const queries = orm(db);
            await queries
              .table("cms_seo_audit_rechecks")
              .updateRaw("position=-1")
              .whereRaw("run_id=? and token=? and position=?", step.runId, step.token, step.position)
              .run();
          }
          throw error;
        }
      };
    },
  }),
  defineJobHandler(auditJob, {
    required: ["database", "queue"],
    create(capabilities) {
      const db = capabilities.get("database") as Database;
      const queue = capabilities.get("queue") as Queue;
      return async ({ runId, ordinal, localPreview }, context) => {
        try { await auditStep(db, queue, runId, ordinal, context.signal, previewInspection(localPreview === true)); }
        catch (error) {
          if (context.attempt >= auditJob.maxAttempts) {
            const queries = orm(db);
            await queries
              .table("cms_seo_audit_runs")
              .where("id", runId)
              .where("state", "running")
              .update({ state: "failed", active_slot: null, failure: "Audit worker failed" })
              .run();
          }
          throw error;
        }
      };
    },
  }),
  defineJobHandler(cmsTranslationApplyRecordJob, {
    required: ["database", "translation", "cache", "queue"],
    create(capabilities) {
      const database = capabilities.get("database") as Database;
      const translation = capabilities.get("translation") as Translation;
      const cache = capabilities.get("cache") as Cache;
      const queue = capabilities.get("queue") as Queue;
      return async (payload) => {
        await applyCmsTranslationRecord(database, translation, payload, cache);
        if (payload.claimId) await completeTranslationEffect(database, payload.key, payload.locale, payload.revision, payload.claimId);
        await drainTranslationEffects(database, queue, translationSettings().inFlightLimit, cache);
      };
    },
  }),
  defineJobHandler(cmsSeoSyncLocalesJob, {
    required: ["database", "queue"],
    create(capabilities) {
      const dependencies = {
        database: capabilities.get("database") as Database,
        queue: capabilities.get("queue") as Queue,
      };
      return async (payload) => { await runSeoSyncLocales(dependencies, payload); };
    },
  }),
  defineJobHandler(cmsSeoFillPageJob, {
    required: ["database", "cache", "ai", "translation", "queue"],
    create(capabilities) {
      const database = capabilities.get("database") as Database;
      const cache = capabilities.get("cache") as Cache;
      const ai = capabilities.get("ai") as AI;
      const translation = capabilities.get("translation") as Translation;
      const queue = capabilities.get("queue") as Queue;
      return async (payload) => {
        await runSeoFillPage({ database, cache, ai, translation, queue }, payload);
      };
    },
  }),
  defineScheduleHandler(entryListSchedule, {
    required: ["database", "cache", "queue", "serviceConfiguration"],
    create(capabilities) {
      return () => publishEntryLists(capabilities.get("database") as Database, capabilities.get("cache") as Cache, undefined,
        capabilities.get("serviceConfiguration") as ServiceConfiguration, async () => capabilities.get("queue") as Queue);
    },
  }),
  defineScheduleHandler(cmsSeoReconcileSchedule, {
    required: ["database", "cache", "queue", "ai"],
    create(capabilities) {
      const database = capabilities.get("database") as Database;
      const cache = capabilities.get("cache") as Cache;
      const dependencies = {
        database,
        cache,
        queue: capabilities.get("queue") as Queue,
        ai: capabilities.get("ai") as AI,
      };
      return async () => {
        if (await runSeoLocaleReconcile(dependencies)) await refreshPublishedSeo(database, cache);
      };
    },
  }),
  defineScheduleHandler(cmsFixedTranslationReconcileSchedule, {
    required: ["database", "translation", "cache"],
    create(capabilities) {
      const database = capabilities.get("database") as Database;
      const translation = capabilities.get("translation") as Translation;
      const cache = capabilities.get("cache") as Cache;
      return async () => {
        const result = await reconcileFixedTranslations(database, translation);
        const entity = await reconcileEntityTranslations(database, translation, 4, cache);
        await syncSiteFieldsTranslation(database, translation);
        await syncPaginationSource(database, translation);
        if (result.failed || entity.failed) throw new Error(`CMS translation synchronization failed for ${result.failed + entity.failed} entries`);
      };
    },
  }),
  defineScheduleHandler(cmsContentTranslationSchedule, {
    required: ["database", "translation", "cache", "serviceConfiguration", "themeKey"],
    create(capabilities) {
      const database = capabilities.get("database") as Database;
      const translation = capabilities.get("translation") as Translation;
      const cache = capabilities.get("cache") as Cache;
      const configuration = capabilities.get("serviceConfiguration") as ServiceConfiguration;
      const themeKey = capabilities.get("themeKey") as string | undefined;
      return async () => {
        const result = await reconcileCmsTranslationSources(database, translation, () =>
          readCurrentThemeTranslationCatalog({ cache, themeKey, allowedOrigins: configuration.allowedOrigins }));
        if (result.failed) throw new Error(`CMS translation source synchronization failed for ${result.failed} documents`);
      };
    },
  }),
  defineScheduleHandler(cmsSiteTranslationSchedule, {
    required: ["database", "translation", "cache", "serviceConfiguration", "themeKey"],
    create(capabilities) {
      const database = capabilities.get("database") as Database;
      const translation = capabilities.get("translation") as Translation;
      const cache = capabilities.get("cache") as Cache;
      const configuration = capabilities.get("serviceConfiguration") as ServiceConfiguration;
      const themeKey = capabilities.get("themeKey") as string | undefined;
      return () => reconcileSiteTranslations(database, translation, () =>
        readCurrentThemeTranslationCatalog({ cache, themeKey, allowedOrigins: configuration.allowedOrigins }), cache);
    },
  }),
  defineScheduleHandler(cmsSiteLocaleCacheSchedule, {
    required: ["database", "cache"],
    create(capabilities) {
      const database = capabilities.get("database") as Database;
      const cache = capabilities.get("cache") as Cache;
      return () => reconcileSiteLocaleCache(database, cache);
    },
  }),
]);

export const cmsTranslationJobModules = defineJobModules({
  definitions: [auditJob, recheckJob, cmsTranslationApplyRecordJob, cmsSeoSyncLocalesJob, cmsSeoFillPageJob, warmTranslatedHomepagesJob, publishTranslationReleaseJob],
  loadHandlers: () => import("./background.ts"),
});

export const cmsSeoScheduleModules = defineScheduleModules({
  definitions: [publicPageSnapshotSchedule, publicFileSchedule, entryListSchedule, cmsSeoReconcileSchedule, cmsFixedTranslationReconcileSchedule, cmsSiteTranslationSchedule, cmsSiteLocaleCacheSchedule, cmsContentTranslationSchedule],
  loadHandlers: () => import("./background.ts"),
});

export const background = defineBackgroundContribution({
  jobs: cmsTranslationJobModules,
  schedules: cmsSeoScheduleModules,
});

registerTranslationFollowUp(async (queue, key, locale, revision, claimId) => {
  if (!parseOwnerTranslationKey(key)) return false;
  await queue.enqueue({
    job: cmsTranslationApplyRecordJob,
    payload: { key, locale, revision, claimId },
  });
  return true;
});

registerTranslationRemoval(async (queue, key, locale, revision, claimId) => {
  if (!parseOwnerTranslationKey(key) || !locale) return false;
  await queue.enqueue({
    job: cmsTranslationApplyRecordJob,
    payload: { key, locale, revision, claimId, removed: true },
  });
  return true;
});

registerTranslationRecordsChanged(async (database, cache, records, queue) => {
  const cmsRecords = records.filter(record => record.key.startsWith("cms."));
  const locales = [...new Set(cmsRecords.map(record => record.locale.toLowerCase()))];
  const staged = await readCmsTranslationPublicationLocales(database, locales);
  if (queue) {
    for (const locale of staged) {
      await queue.enqueue({ job: publishTranslationReleaseJob, payload: { locale, generation: createTranslationReleaseGeneration() } });
    }
  }
  const immediate = locales.filter(locale => !staged.has(locale));
  const generation = await invalidateTranslationLocales(cache, immediate);
  if (!generation || !queue) return;
  const pendingOwnerLocales = new Set(cmsRecords.flatMap(record => {
    const owner = parseOwnerTranslationKey(record.key);
    return owner?.ownerType === "siteModuleEntry" || owner?.ownerType === "siteModule" ? [record.locale.toLowerCase()] : [];
  }));
  const readyLocales = immediate.filter(locale => !pendingOwnerLocales.has(locale));
  if (readyLocales.length) await queue.enqueue({ job: warmTranslatedHomepagesJob, payload: { generation, locales: readyLocales } });
});
