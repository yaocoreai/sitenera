import { orm } from "@platform/database/builder.ts";
import { cmsAssetTypes, type CmsAssetType } from "@service/features/cms/contract/asset-type.ts";
import type { Database } from "@platform/capability/contracts.ts";
import { findPublicMountedStorageEntry } from "../../common/storage/service.ts";
import { publicStorageFileUrl } from "../../common/storage/service.ts";
import { assetProvider, assetResourceDriverAddress, assetStorageMountKey } from "../cms/service.ts";

export type ChatAssetType = CmsAssetType;

export function isChatAssetType(value: string): value is ChatAssetType {
  return (cmsAssetTypes as readonly string[]).includes(value);
}

export type ChatPublicAsset = Readonly<{
  id: string;
  type: ChatAssetType;
  url: string;
  alt: string;
  contentType: string;
}>;

type AssetRow = Readonly<{
  id: string;
  alt: string | null;
  asset_type: string;
  content_type: string | null;
  status: string;
  resource_id: string;
  provider_key: string;
  source_status: string;
}>;

export async function resolveChatAssets(database: Database, _siteId: string, ids: readonly string[], publicStorageBase?: string) {
  const unique = [...new Set(ids.filter(Boolean))];
  const resolved = new Map<string, ChatPublicAsset>();
  if (!unique.length) return resolved;
  const db = orm(database);
  const rows = await db
    .table("cms_asset_resource_extensions")
    .as("e")
    .selectRaw(
      "e.id, e.alt, e.asset_type, e.content_type, e.status, e.resource_id, s.provider_key, s.status as source_status",
    )
    .joinRaw("join cms_asset_sources s on s.id = e.source_id")
    .whereRaw(`e.id in (${unique.map(() => "?").join(",")})`)
    .statement(...unique)
    .all<AssetRow>();
  await Promise.all(rows.results.map(async (row) => {
    const asset = await publicAsset(database, row, publicStorageBase);
    if (asset) resolved.set(row.id, asset);
  }));
  return resolved;
}

async function publicAsset(database: Database, row: AssetRow, publicStorageBase?: string): Promise<ChatPublicAsset | undefined> {
  if (row.status !== "active" || row.source_status !== "active" || !isChatAssetType(row.asset_type)) return undefined;
  let driver: string;
  try {
    driver = assetProvider(row.provider_key).resourceDriverKey;
  } catch {
    return undefined;
  }
  const addressKind = assetResourceDriverAddress(driver);
  const address = addressKind === "resource"
    ? row.resource_id
    : addressKind === "storage"
      ? await storageAddress(database, row.resource_id, publicStorageBase)
      : "";
  const url = publicChatAssetUrl(address);
  if (!url) return undefined;
  return {
    id: row.id,
    type: row.asset_type,
    url,
    alt: row.alt?.trim() ?? "",
    contentType: row.content_type?.trim() ?? "",
  };
}

/** Remote files stay on https. Site files use the public storage root when it is configured. */
function publicChatAssetUrl(address: string) {
  if (address.startsWith("https://") || address.startsWith("http://")) {
    try {
      const url = new URL(address);
      if (url.username || url.password) return "";
      return address;
    } catch {
      return "";
    }
  }
  if (address.startsWith("/_/public/storage/content?")) return address;
  return "";
}

async function storageAddress(database: Database, resourceId: string, publicStorageBase?: string) {
  const entry = await findPublicMountedStorageEntry(database, {
    id: resourceId,
    mountKey: assetStorageMountKey,
  });
  if (!entry?.storageKey || !entry.deliveryPath) return "";
  return publicStorageFileUrl(publicStorageBase, entry.storageKey, entry.deliveryPath);
}
