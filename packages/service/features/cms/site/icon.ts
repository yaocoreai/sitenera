import type { Database } from "@platform/capability/contracts.ts";
import type { FileCache } from "@platform/http/file-cache.ts";
import type { Storage } from "../../../common/storage/contracts.ts";
import { formatAssetReference, isCmsAssetRef } from "@service/features/cms/contract/resource-ref.ts";
import { readPublishedImageFile } from "../asset/service.ts";
import { ownFieldValue } from "../value/field-value.ts";
import { frameworkLogo } from "./framework-logo.ts";
import { readSiteFields } from "./fields.ts";

export const siteIconFieldKey = "seo_favicon";
export const siteNameFieldKey = "title";
export const defaultSiteName = "Sitenera";

const siteIconCache: FileCache = {
  browserTtlSeconds: 60,
  sharedTtlSeconds: 60,
  staleWhileRevalidateSeconds: 60,
  surrogateKeys: ["cms-site-icon"],
};

const iconContentTypes = new Map([
  ["image/png", "image/png"],
  ["image/jpeg", "image/jpeg"],
  ["image/gif", "image/gif"],
  ["image/webp", "image/webp"],
  ["image/avif", "image/avif"],
  ["image/bmp", "image/bmp"],
  ["image/x-icon", "image/x-icon"],
  ["image/vnd.microsoft.icon", "image/vnd.microsoft.icon"],
  ["image/svg+xml", "image/svg+xml"],
  ["image/svg", "image/svg+xml"],
]);

export type SiteIconFile =
  | Readonly<{ location: string }>
  | Readonly<{ body: BodyInit; contentType: string; etag?: string; cache: FileCache }>;

export async function resolveSiteIcon(database: Database, storage: Storage, color?: string): Promise<SiteIconFile> {
  const stored = await readSiteFields(database);
  const assetId = siteIconAssetId(stored?.snapshot.fields);
  const file = assetId ? await readPublishedImageFile(database, storage, assetId) : undefined;
  if (file && "location" in file) return { location: file.location };
  const contentType = file ? iconContentTypes.get(file.contentType) : undefined;
  const etag = file?.etag ? quotedEtag(file.etag) : undefined;
  if (file && contentType) {
    return { body: file.body, contentType, ...(etag ? { etag } : {}), cache: siteIconCache };
  }
  const logo = frameworkLogo(color);
  return { body: logo.body, contentType: "image/svg+xml; charset=utf-8", etag: logo.etag, cache: siteIconCache };
}

export async function resolveSiteName(database: Database): Promise<string> {
  const stored = await readSiteFields(database);
  const value = ownFieldValue(stored?.snapshot.fields, siteNameFieldKey);
  const name = typeof value === "string" ? value.trim() : "";
  return name || defaultSiteName;
}

export function siteIconAssetId(fields: Readonly<Record<string, unknown>> | undefined) {
  const value = ownFieldValue(fields, siteIconFieldKey);
  const reference = formatAssetReference("image");
  return isCmsAssetRef(value) && value.reference === reference ? value.id : undefined;
}

function quotedEtag(value: string) {
  const token = value.trim();
  if (!token || /[\r\n"]/.test(token)) return undefined;
  return `"${token}"`;
}
