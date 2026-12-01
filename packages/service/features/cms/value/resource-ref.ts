import { cmsAssetContentPrefixes, cmsPosterAssetType, cmsStoredAssetRole } from "@service/features/cms/contract/asset-role.ts";
import {
  cmsLinkAssetType,
  isCmsStoredAssetType,
  type CmsAssetType,
  type CmsStoredAssetType,
} from "@service/features/cms/contract/resource-ref.ts";

export { cmsPosterAssetType, cmsStoredAssetRole };

export {
  cmsAssetReferenceValues,
  cmsAssetTypes,
  cmsDeclaredModuleReference,
  cmsModuleReferenceFits,
  cmsResourceReferenceFits,
  cmsLinkAssetType,
  cmsModuleReferencePattern,
  cmsReferenceIsAsset,
  cmsStoredAssetReferenceValues,
  cmsStoredAssetTypes,
  formatAssetReference,
  formatModuleReference,
  isCmsAssetRef,
  isCmsAssetType,
  isCmsLinkAssetRef,
  isCmsModuleRef,
  isCmsResourceRef,
  isCmsStoredAssetType,
  cmsStoredLinkRole,
  parseCmsReference,
} from "@service/features/cms/contract/resource-ref.ts";
export type {
  CmsAssetReference,
  CmsAssetType,
  CmsResourceRef,
  CmsStoredAssetType,
  ParsedCmsReference,
} from "@service/features/cms/contract/resource-ref.ts";

const publicAssetFaces = {
  file: "stored",
  image: "stored",
  audio: "stored",
  video: "stored",
  link: "link",
} as const satisfies Record<CmsStoredAssetType, "stored" | "link">;

export function cmsPublicAssetFace(assetType: string): "stored" | "link" {
  return isCmsStoredAssetType(assetType) ? publicAssetFaces[assetType] : "stored";
}

type ExactAssetKind = Exclude<CmsAssetType, "file">;

function ownAssetAccepts<const Table extends { [Type in ExactAssetKind]: Type }>(table: Table) {
  const accepts = {} as { [Type in ExactAssetKind]: (actual: string) => boolean };
  for (const kind of Object.keys(table) as ExactAssetKind[]) accepts[kind] = (actual) => actual === kind;
  return accepts;
}

const assetReferenceAccepts = {
  file: (actual: string) => actual !== cmsLinkAssetType,
  ...ownAssetAccepts({ image: "image", audio: "audio", video: "video" }),
} satisfies Record<CmsAssetType, (actual: string) => boolean>;

export function cmsAssetReferenceAccepts(resourceType: CmsAssetType, actual: string): boolean {
  return assetReferenceAccepts[resourceType](actual);
}

const namedStorageAssetTypes = {
  file: undefined,
  image: "image",
  audio: "audio",
  video: "video",
  link: undefined,
} as const satisfies Record<CmsStoredAssetType, Exclude<CmsAssetType, "file"> | undefined>;

type NamedStorageIsOwnType = {
  [Type in CmsStoredAssetType]: (typeof namedStorageAssetTypes)[Type] extends Type
    ? true
    : (typeof namedStorageAssetTypes)[Type] extends undefined
      ? true
      : never
}[CmsStoredAssetType];
const namedStorageIsOwnType: NamedStorageIsOwnType = true;
void namedStorageIsOwnType;

const storageCatalogKinds = {
  file: "binary",
  image: "image",
  audio: "audio",
  video: "video",
} as const satisfies Record<CmsAssetType, "image" | "audio" | "video" | "binary">;

type CatalogKindMatchesAsset = {
  [Type in CmsAssetType]: Type extends "file"
    ? (typeof storageCatalogKinds)[Type] extends "binary" ? true : never
    : (typeof storageCatalogKinds)[Type] extends Type ? true : never
}[CmsAssetType];
const catalogKindMatchesAsset: CatalogKindMatchesAsset = true;
void catalogKindMatchesAsset;

const fileContentCatalogKinds = {
  "application/pdf": "document",
} as const satisfies Record<string, "document">;

const catalogKindForAsset = {
  file: (contentType: string) => Object.hasOwn(fileContentCatalogKinds, contentType) ? fileContentCatalogKinds[contentType as keyof typeof fileContentCatalogKinds] : storageCatalogKinds.file,
  image: () => storageCatalogKinds.image,
  audio: () => storageCatalogKinds.audio,
  video: () => storageCatalogKinds.video,
} satisfies Record<CmsAssetType, (contentType: string) => "image" | "video" | "audio" | "document" | "binary">;

export function cmsStorageCatalogKind(contentType: string): "image" | "video" | "audio" | "document" | "binary" {
  return catalogKindForAsset[cmsStorageAssetType(null, contentType)](contentType);
}

export function cmsStorageAssetType(assetType: string | null | undefined, contentType: string | null | undefined): CmsAssetType {
  if (assetType && isCmsStoredAssetType(assetType)) {
    const named = namedStorageAssetTypes[assetType];
    if (named) return named;
  }
  const content = contentType ?? "";
  for (const [prefix, kind] of cmsAssetContentPrefixes) {
    if (content.startsWith(prefix)) return kind;
  }
  return "file";
}
