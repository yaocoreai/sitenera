import { orm } from "@platform/database/builder.ts";
import type { Cache, Database } from "@platform/capability/contracts.ts";
import type { AppContext } from "../../../common/app/context.ts";
import { registerStoragePublicationChanged } from "../../../common/storage/publication.ts";
import { assetPublicationGenerationKey } from "../page/ref-type.ts";
import { requestSiteHtmlPublication } from "../page/publication.ts";
import { forgetSitePageDocuments } from "../page/service.ts";

const idChunk = 80;

export async function forgetAssetsForStorageEntries(database: Database, cache: Cache, entryIds: readonly string[], app?: AppContext) {
  const ids = [...new Set(entryIds.map((id) => id.trim()).filter(Boolean))];
  const assetIds = new Set<string>();
  for (let offset = 0; offset < ids.length; offset += idChunk) {
    const chunk = ids.slice(offset, offset + idChunk);
    const db = orm(database);
    const rows = await db
      .table("cms_asset_resource_extensions")
      .select("id")
      .whereIn("resource_id", chunk)
      .getResult<{ id: string }>();
    for (const row of rows.results) assetIds.add(row.id);
  }
  if (!assetIds.size) return;
  const prefixes = ["asset:", "route:", "page-document:", "sitemap-scan:", "merchant-feed:"];
  const keys = await (cache.listByPrefix?.(prefixes) ?? cache.list());
  const generation = crypto.randomUUID();
  await Promise.all([
    ...[...assetIds].map(id => cache.put(assetPublicationGenerationKey(id), generation)),
    ...keys.filter(key => key.startsWith("asset:") && assetIds.has(key.slice(key.lastIndexOf(":") + 1))).map(key => cache.delete(key)),
  ]);
  await forgetSitePageDocuments(database, cache, undefined, keys, { payloadChanged: true, publicFilesChanged: false });
  if (app) await requestSiteHtmlPublication(app);
}

registerStoragePublicationChanged(forgetAssetsForStorageEntries);
