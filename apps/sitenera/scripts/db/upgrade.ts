import type { Cache } from "@platform/cache/contracts.ts";
import type { Database } from "@platform/capability/contracts.ts";
import { entryDocumentGenerationKey } from "@platform/http/cache-control.ts";
import { migrateDatabase } from "./run.ts";

const publicDocumentPrefixes = ["layout:", "template:", "page:", "page-locale:", "page-document:", "route:"];
const documentTranslation = /^(?:translation:source:|translation:record:[^:]+:)cms\.(?:(?:layout|template)\.|module\.[^.]+\.[^.]+\.page\.)/;

export async function upgradeDatabase(database: Database, cache: Cache, root: string) {
  const migration = await migrateDatabase(database, root);
  try {
    const keys = (await cache.list()).filter((key) => key === "seo-modules"
      || publicDocumentPrefixes.some((prefix) => key.startsWith(prefix))
      || documentTranslation.test(key));
    const batchSize = 32;
    for (let offset = 0; offset < keys.length; offset += batchSize) {
      const settled = await Promise.allSettled(keys.slice(offset, offset + batchSize).map((key) => cache.delete(key)));
      const failure = settled.find((result) => result.status === "rejected");
      if (failure) throw failure.reason;
    }
    await cache.put(entryDocumentGenerationKey, crypto.randomUUID());
    return { ...migration, invalidated: keys.length };
  } catch (cause) {
    throw new Error("Database migrations completed, but public CMS cache invalidation failed. Rerun the same upgrade command.", { cause });
  }
}
