import { cmsAssetContentPrefixes } from "../../contract/asset-role.ts";
import { cmsAssetDelivery } from "../../contract/asset-delivery.ts";
import { cmsAssetTypes, type CmsAssetType } from "../../contract/asset-type.ts";
import {
  isMediaMimeType,
  isPdfMimeType,
  isTextPreviewMimeType,
  mimeTypeEssence,
} from "@admin/features/internal/storage/public";

const previewMimeByExtension: Readonly<Record<string, string>> = {
  pdf: "application/pdf",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  avif: "image/avif",
  bmp: "image/bmp",
  ico: "image/x-icon",
  mp4: "video/mp4",
  webm: "video/webm",
  ogv: "video/ogg",
  mov: "video/quicktime",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  ogg: "audio/ogg",
  m4a: "audio/mp4",
  aac: "audio/aac",
  flac: "audio/flac",
  txt: "text/plain",
  md: "text/markdown",
  csv: "text/csv",
  html: "text/html",
  htm: "text/html",
  css: "text/css",
  js: "text/javascript",
  mjs: "text/javascript",
  json: "application/json",
  xml: "application/xml",
};

function mediaPreviewMimeFor(type: CmsAssetType) {
  const prefix = cmsAssetContentPrefixes.find(([, kind]) => kind === type)?.[0];
  return prefix ? `${prefix}*` : undefined;
}

const mediaPreviewMime = {} as Record<CmsAssetType, string | undefined>;
for (const type of cmsAssetTypes) mediaPreviewMime[type] = mediaPreviewMimeFor(type);

export function previewMimeFromFilename(value: string | undefined) {
  if (!value) return undefined;
  const path = filenamePath(value);
  const dot = path.lastIndexOf(".");
  if (dot <= 0 || dot === path.length - 1) return undefined;
  return previewMimeByExtension[path.slice(dot + 1).toLowerCase()];
}

export function resolveCmsAssetPreviewMime(input: {
  contentType?: string;
  name?: string;
  url?: string;
  assetType?: CmsAssetType;
}) {
  const named =
    previewMimeFromFilename(input.name) ?? previewMimeFromFilename(input.url);
  const stored = input.contentType?.trim();
  if (stored && mimeTypeEssence(stored) !== "application/octet-stream")
    return stored;
  return (
    named ??
    (input.assetType ? mediaPreviewMime[input.assetType] : undefined) ??
    stored
  );
}

export function isCmsPreviewableMime(mime: string | undefined) {
  if (!mime) return false;
  return (
    isMediaMimeType(mime) ||
    isPdfMimeType(mime) ||
    isTextPreviewMimeType(mime) ||
    mimeTypeEssence(mime) === "application/octet-stream"
  );
}

export function cmsPreviewMediaKind(mime: string | undefined) {
  if (!mime) return undefined;
  const type = mimeTypeEssence(mime);
  for (const [prefix, kind] of cmsAssetContentPrefixes) {
    if (type.startsWith(prefix)) return kind;
  }
  return undefined;
}

export function cmsAssetStoredContentType(asset: {
  contentType?: string;
  delivery?: { type?: string; contentType?: string };
}) {
  const delivery = asset.delivery;
  return (
    asset.contentType ??
    (delivery && cmsAssetDelivery(delivery.type) === "file" ? delivery.contentType : undefined)
  );
}

/** Browse/extension resources may keep MIME on `contentType` or `delivery.contentType`. */
export function resolveCmsBrowseAssetPreviewMime(asset: {
  contentType?: string;
  title: string;
  logicalPath?: string;
  assetType: CmsAssetType;
  delivery?: { type?: string; url?: string; contentType?: string };
}) {
  return resolveCmsAssetPreviewMime({
    contentType: cmsAssetStoredContentType(asset),
    name: asset.title,
    url:
      (asset.delivery && cmsAssetDelivery(asset.delivery.type) === "file" ? asset.delivery.url : undefined) ??
      asset.logicalPath,
    assetType: asset.assetType,
  });
}

function filenamePath(value: string) {
  const trimmed = value.trim();
  try {
    if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed))
      return new URL(trimmed).pathname.split("/").pop() ?? "";
  } catch {
    /* use the raw path */
  }
  return trimmed.split(/[?#]/, 1)[0]?.split("/").pop() ?? trimmed;
}
