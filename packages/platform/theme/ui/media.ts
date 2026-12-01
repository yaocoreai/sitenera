import type { PublicRefs } from "../payload.ts";
import { asRecord, assetUrl, findAsset, httpsAddress, publicAssetBuckets, publicHref, readString } from "../refs.ts";
import { placeholder, type PlaceholderName } from "./placeholder/index.ts";
import { cmsEmbedGroup, type CmsEmbedGroup } from "./rich-text.ts";

export function mediaAddress(value: string) {
  const safe = publicHref(value);
  if (safe) return safe;
  const href = value.trim();
  if (!href || href.length > 2048 || /[\u0000-\u001f\u007f\\]/.test(href)) return "";
  return httpsAddress(href);
}

export function imageField(payload: { refs?: PublicRefs }, value: unknown) {
  const row = asRecord(value);
  const label = readString(row?.label);
  const file = asRecord(row?.file);
  const asset = findAsset(payload, file ?? value);
  const linked = typeof (file ?? row)?.reference === "string" || typeof (file ?? row)?.id === "string";
  return {
    label,
    src: mediaAddress(linked ? assetUrl(asset) : readString(row?.url) || readString(file?.url)),
    alt: label || (linked ? asset?.alt ?? "" : readString(row?.alt)),
    width: mediaDimension(asset?.width),
    height: mediaDimension(asset?.height),
  };
}

export type AssetView =
  | { kind: "empty" }
  | { kind: "image"; src: string; alt: string; width?: number; height?: number }
  | { kind: "video"; src: string; alt: string; contentType: string; width?: number; height?: number; poster?: string }
  | { kind: "audio"; src: string; alt: string; title: string; contentType: string }
  | { kind: "embed"; src: string; title: string; group: CmsEmbedGroup }
  | { kind: "file"; src: string; title: string; contentType: string; external: boolean; byteSize?: number }
  | { kind: "link"; src: string; title: string; external: boolean };

export function assetField(payload: { refs?: PublicRefs }, value: unknown): AssetView {
  const row = asRecord(value);
  const file = asRecord(row?.file);
  const source = file ?? row;
  const reference = readString(source?.reference);
  const bucket = publicAssetBuckets.find((key) => reference === `asset.${key}`) ?? "";
  const linked = typeof source?.reference === "string" || typeof source?.id === "string";
  const asset = findAsset(payload, source);
  const image = imageField(payload, value);
  const contentType = mimeType(linked ? asset?.contentType : readString(row?.contentType) || readString(file?.contentType) || asset?.contentType);
  const title = (linked ? readString(asset?.title) : readString(row?.title) || readString(asset?.title)).trim();
  const poster = posterAddress(linked ? asset?.poster : source?.poster);
  const byteSize = countedBytes(linked ? asset?.byteSize : source?.byteSize);
  if (!image.src) return { kind: "empty" };
  if (bucket === "link") return { kind: "link", src: image.src, title: resourceLabel(title, image.alt, image.src), external: externalAddress(image.src) };
  const embed = cmsEmbedGroup(image.src);
  if (embed) return { kind: "embed", src: image.src, title: resourceLabel(title, image.alt, embed === "audio" ? "Audio" : "Video"), group: embed };
  const width = image.width ?? dimension(source?.width);
  const height = image.height ?? dimension(source?.height);
  if (contentType.startsWith("image/") || bucket === "image") return { kind: "image", src: image.src, alt: image.alt, width, height };
  if (contentType.startsWith("video/") || bucket === "video") return { kind: "video", src: image.src, alt: image.alt, contentType, width, height, ...(poster ? { poster } : {}) };
  if (contentType.startsWith("audio/") || bucket === "audio") return { kind: "audio", src: image.src, alt: image.alt, title: resourceLabel(title, image.alt, image.src), contentType };
  return { kind: "file", src: image.src, title: resourceLabel(title, image.alt, image.src), contentType, ...(byteSize === undefined ? {} : { byteSize }), external: externalAddress(image.src) };
}

function posterAddress(value: unknown) {
  if (typeof value === "string") return mediaAddress(value);
  return mediaAddress(readString(asRecord(value)?.url));
}

function countedBytes(value: unknown) {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : undefined;
}

export function fileSizeLabel(bytes: number) {
  if (!Number.isInteger(bytes) || bytes < 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  const megabytes = bytes / (1024 * 1024);
  const text = megabytes >= 10 ? String(Math.round(megabytes)) : megabytes.toFixed(1).replace(/\.0$/, "");
  return `${text} MB`;
}

const fileTypeLabels: Readonly<Record<string, string>> = {
  "application/pdf": "PDF",
  "application/zip": "ZIP",
  "application/x-zip-compressed": "ZIP",
  "application/gzip": "GZ",
  "application/x-gzip": "GZ",
  "application/x-tar": "TAR",
  "application/vnd.rar": "RAR",
  "application/x-rar-compressed": "RAR",
  "application/x-7z-compressed": "7Z",
  "application/msword": "DOC",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "DOCX",
  "application/vnd.ms-excel": "XLS",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "XLSX",
  "text/csv": "CSV",
  "application/vnd.ms-powerpoint": "PPT",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "PPTX",
  "text/plain": "TXT",
  "application/json": "JSON",
  "application/xml": "XML",
  "text/xml": "XML",
};

export function fileTypeLabel(contentType: string, src: string) {
  const known = fileTypeLabels[contentType];
  if (known) return known;
  const path = src.split(/[?#]/)[0] ?? "";
  const name = path.split("/").filter(Boolean).at(-1) ?? "";
  const extension = name.slice(name.lastIndexOf(".") + 1);
  return name.includes(".") && /^[A-Za-z0-9]{1,8}$/.test(extension) ? extension.toUpperCase() : "";
}

function dimension(value: unknown) {
  return typeof value === "number" ? mediaDimension(value) : undefined;
}

function mimeType(value: unknown) {
  const type = readString(value).toLowerCase().split(";")[0]?.trim() ?? "";
  return /^[\w.+-]+\/[\w.+-]+$/.test(type) ? type : "";
}

function externalAddress(src: string) {
  return !src.startsWith("/");
}

function resourceLabel(title: string, alt: string, src: string) {
  const text = title.trim() || alt.trim();
  if (text) return text;
  const path = src.split(/[?#]/)[0] ?? "";
  const name = path.split("/").filter(Boolean).at(-1) ?? "";
  if (!name) return src;
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
}

/** A generated placeholder is decorative. Alt stays only when a real address is shown. */
export function presentedAlt(alt: string | undefined, address: string) {
  return address ? alt ?? "" : "";
}

export function mediaDimension(value: number | undefined) {
  return Number.isInteger(value) && value && value > 0 ? value : undefined;
}

/** Pixel size from the file header. PNG, GIF, JPEG, and WebP VP8X. Unknown bytes return undefined. */
export function imageSize(bytes: Uint8Array) {
  return pngSize(bytes) ?? gifSize(bytes) ?? jpegSize(bytes) ?? webpSize(bytes);
}

function imageBox(width: number, height: number) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > 20000 || height > 20000) return;
  return { width, height };
}

function pngSize(bytes: Uint8Array) {
  if (bytes.length < 24 || bytes[0] !== 0x89 || bytes[1] !== 0x50 || bytes[2] !== 0x4e || bytes[3] !== 0x47) return;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return imageBox(view.getUint32(16), view.getUint32(20));
}

function gifSize(bytes: Uint8Array) {
  if (bytes.length < 10 || bytes[0] !== 0x47 || bytes[1] !== 0x49 || bytes[2] !== 0x46) return;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return imageBox(view.getUint16(6, true), view.getUint16(8, true));
}

function jpegSize(bytes: Uint8Array) {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return;
  let offset = 2;
  while (offset + 9 < bytes.length) {
    if (bytes[offset] !== 0xff) return;
    const marker = bytes[offset + 1] ?? 0;
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) {
      offset += 2;
      continue;
    }
    const length = ((bytes[offset + 2] ?? 0) << 8) | (bytes[offset + 3] ?? 0);
    if (length < 2 || offset + 2 + length > bytes.length) return;
    const frame = marker >= 0xc0 && marker <= 0xc3;
    if (frame) {
      const height = ((bytes[offset + 5] ?? 0) << 8) | (bytes[offset + 6] ?? 0);
      const width = ((bytes[offset + 7] ?? 0) << 8) | (bytes[offset + 8] ?? 0);
      return imageBox(width, height);
    }
    offset += 2 + length;
  }
}

function webpSize(bytes: Uint8Array) {
  if (bytes.length < 30 || !startsWith(bytes, 0, "RIFF") || !startsWith(bytes, 8, "WEBP") || !startsWith(bytes, 12, "VP8X")) return;
  const width = 1 + (bytes[24] ?? 0) + ((bytes[25] ?? 0) << 8) + ((bytes[26] ?? 0) << 16);
  const height = 1 + (bytes[27] ?? 0) + ((bytes[28] ?? 0) << 8) + ((bytes[29] ?? 0) << 16);
  return imageBox(width, height);
}

function startsWith(bytes: Uint8Array, offset: number, text: string) {
  for (let index = 0; index < text.length; index += 1) {
    if (bytes[offset + index] !== text.charCodeAt(index)) return false;
  }
  return true;
}

export async function resolvedMedia(
  src: string | undefined,
  requested: PlaceholderName | false | undefined,
  fallbackName: PlaceholderName,
  width?: number,
  height?: number,
) {
  const address = mediaAddress(src ?? "");
  const name = requested === false ? undefined : requested ?? fallbackName;
  const dimension = { width: mediaDimension(width), height: mediaDimension(height) };
  const fallback = !address && name ? await placeholder(name, dimension) : "";
  return { address, name, source: address || fallback, ...dimension };
}
