import type { Cache, Database } from "@platform/capability/contracts.ts";
import { CmsNotFoundError } from "../site/service.ts";
import { createCmsThemeService } from "../theme/service.ts";
import { refreshPagePublication } from "./publication.ts";
import { markSnapshotWorkReplayed, unappliedPageSnapshotWork } from "./snapshot-work.ts";

export async function repairPageSnapshotInvalidation(database: Database, cache: Cache, pageId: string, locale: string | undefined,
  targets?: readonly { url: string; locale: string }[], kind?: "seo") {
  if (kind === "seo") return refreshPagePublication(database, cache, { kind, pageId, locale }, targets);
  if (locale) return refreshPagePublication(database, cache, { kind: "locale-content", pageId, locale }, targets);
  const page = await createCmsThemeService(database).readPageDocument(pageId).catch(error => {
    if (!(error instanceof CmsNotFoundError)) throw error;
    return undefined;
  });
  return refreshPagePublication(database, cache, { kind: "content", pageId, entryId: page?.entryId }, targets);
}

export async function recoverPendingPageInvalidations(database: Database, cache: Cache) {
  for await (const { pageId, locale, token, kind } of unappliedPageSnapshotWork(database, cache)) {
    await repairPageSnapshotInvalidation(database, cache, pageId, locale, undefined, kind);
    await markSnapshotWorkReplayed(cache, token);
  }
}
