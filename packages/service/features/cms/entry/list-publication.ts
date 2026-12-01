import type { Cache, Database } from "@platform/capability/contracts.ts";
import { log } from "@platform/log/index.ts";
import type { AppContext, ServiceConfiguration } from "../../../common/app/context.ts";
import type { JobPublisher } from "../../../common/queue/model/contracts.ts";
import { enqueueSiteHtmlPublication } from "../page/html-warm.ts";
import { retireObsoleteStaticPageRoutes } from "../page/publication.ts";
import { automaticStaticOrigins } from "../page/static-origin-routes.ts";
import { refreshEntryRecord } from "../page/record-cache.ts";
import { defineSchedule } from "../../../common/schedule/service.ts";
import { advancePageDocumentGeneration } from "../page/service.ts";
import { acknowledgeLists, refreshPendingLists } from "./list-cache.ts";

export const entryListSchedule = defineSchedule({
  key: "cms.entry-lists.reconcile", revision: 1, cron: "* * * * *", replaySafety: "idempotent",
});

export async function publishCommittedEntryLists(app: Pick<AppContext, "database" | "cache" | "configuration" | "platform" | "jobPublisher">, moduleId: string) {
  try {
    await publishEntryLists(await app.database(), await app.cache(), moduleId, app.configuration,
      app.platform?.mode === "production" ? () => app.jobPublisher() : undefined);
    return true;
  } catch (error) {
    log.warn({ module: "cms", feature: "entry-lists", message: `Entry list publication pending for module ${moduleId}`, error });
    return false;
  }
}

export async function publishEntryLists(database: Database, cache: Cache, moduleId?: string, configuration?: ServiceConfiguration,
  openQueue?: () => Promise<JobPublisher>) {
  const pending = await refreshPendingLists(database, cache, id => refreshEntryRecord(database, cache, id), moduleId);
  if (moduleId || pending.length) {
    await advancePageDocumentGeneration(cache, database);
    if (configuration) await retireObsoleteStaticPageRoutes(database, cache, configuration);
    if (openQueue && configuration && (configuration.staticDocumentUrls?.length || automaticStaticOrigins(configuration).length)) {
      await enqueueSiteHtmlPublication(await openQueue());
    }
  }
  await acknowledgeLists(database, pending);
}
