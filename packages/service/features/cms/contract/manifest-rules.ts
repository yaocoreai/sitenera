import { cmsAssetTypes, type CmsAssetType } from "./asset-type.ts";
import { type CmsSummaryRole } from "./summary-role.ts";
import { cmsValueTypeShape, isCmsLinkValueType, type CmsLinkValueTypeName, type CmsResourceValueTypeName } from "./value-resource.ts";
import { type CmsValueTypeName, type UniqueStringList } from "./value-type.ts";
import { isCmsDocumentValueType, isCmsValueProjection, type CmsDocumentValueType, type CmsJsonValueType, type CmsStringValueType } from "./translation-projection.ts";
import type { CmsBranchValueType } from "./value-walk.ts";

export const propertyKeyPattern = /^[a-z0-9]+(?:[-_][a-z0-9]+)*$/;
export const moduleKeyPattern = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/;
export const cmsModuleReferencePattern = /^module\.[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/;

export const manifestPropertyTypeNames = [
  "text", "textarea", "markdown", "code", "number", "slider", "point", "points", "switch", "date", "time", "datetime", "color", "select", "price",
  "html", "rich", "json", "object", "array", "tree", "table", "link", "links",
  "file", "files", "image", "images", "audio", "audios", "video", "videos", "module", "modules",
] as const satisfies readonly CmsValueTypeName[];
export type ManifestPropertyType = (typeof manifestPropertyTypeNames)[number];

type ManifestPropertyPartition = ManifestPropertyType extends CmsValueTypeName
  ? CmsValueTypeName extends ManifestPropertyType ? true : never
  : never;
const manifestPropertyPartition: ManifestPropertyPartition = true;
void manifestPropertyPartition;
type ManifestPropertyNamesAreUnique = UniqueStringList<typeof manifestPropertyTypeNames> extends true ? true : never;
const manifestPropertyNamesAreUnique: ManifestPropertyNamesAreUnique = true;
void manifestPropertyNamesAreUnique;
export const manifestPropertyTypes = new Set<string>(manifestPropertyTypeNames);

export function manifestPropertyType(type: string | undefined): ManifestPropertyType | undefined {
  return type && manifestPropertyTypes.has(type) ? type as ManifestPropertyType : undefined;
}

type ManifestScalarType = Exclude<ManifestPropertyType, CmsResourceValueTypeName | CmsBranchValueType | CmsDocumentValueType | CmsStringValueType | CmsJsonValueType | CmsLinkValueTypeName>;

const scalarTextSummary = {
  code: false,
  number: false,
  slider: false,
  point: false,
  points: false,
  switch: false,
  date: false,
  time: false,
  datetime: false,
  color: false,
  select: false,
  price: false,
} satisfies Record<ManifestScalarType, boolean>;

let textSummaryByType: Record<ManifestPropertyType, boolean> | undefined;

function textSummaryRecord() {
  if (textSummaryByType) return textSummaryByType;
  const record = {} as Record<ManifestPropertyType, boolean>;
  for (const type of manifestPropertyTypeNames) {
    const shape = cmsValueTypeShape(type);
    record[type] = shape.resource || shape.walk !== "none" || isCmsValueProjection(type, "json") || isCmsLinkValueType(type) ? false : isCmsDocumentValueType(type) || isCmsValueProjection(type, "string") ? true : scalarTextSummary[type as ManifestScalarType];
  }
  textSummaryByType = record;
  return record;
}

type ImageSummaryScalarType = Exclude<ManifestPropertyType, CmsResourceValueTypeName | CmsBranchValueType | CmsDocumentValueType | CmsStringValueType | CmsJsonValueType | CmsLinkValueTypeName>;

const imageSummaryByType = {
  code: false,
  number: false,
  slider: false,
  point: false,
  points: false,
  switch: false,
  date: false,
  time: false,
  datetime: false,
  color: false,
  select: false,
  price: false,
} satisfies Record<ImageSummaryScalarType, boolean>;

const singleCardImageKinds = {
  file: true,
  image: true,
  audio: false,
  video: false,
} as const satisfies Record<CmsAssetType, boolean>;

function singleCardImageKind(kind: string) {
  return (cmsAssetTypes as readonly string[]).includes(kind) && singleCardImageKinds[kind as CmsAssetType];
}

let imageSummaryRecorded: Record<ManifestPropertyType, boolean> | undefined;

function imageSummaryRecord() {
  if (imageSummaryRecorded) return imageSummaryRecorded;
  const record = {} as Record<ManifestPropertyType, boolean>;
  for (const type of manifestPropertyTypeNames) {
    const shape = cmsValueTypeShape(type);
    const assetKind = shape.item ?? type;
    const singleCardImage = shape.resource === "asset" && !shape.many && singleCardImageKind(assetKind);
    record[type] = shape.walk !== "none" || isCmsDocumentValueType(type) || isCmsValueProjection(type, "string") || isCmsValueProjection(type, "json") || isCmsLinkValueType(type)
      ? false
      : shape.resource
        ? singleCardImage
        : imageSummaryByType[type as ImageSummaryScalarType];
  }
  imageSummaryRecorded = record;
  return record;
}

export const textSummaryTypes = {
  has(type: string) {
    return manifestPropertyTypes.has(type) && textSummaryRecord()[type as ManifestPropertyType] === true;
  },
};
export const imageSummaryTypes = {
  has(type: string) {
    return manifestPropertyTypes.has(type) && imageSummaryRecord()[type as ManifestPropertyType] === true;
  },
};

const summaryRoleEligibility = {
  title: textSummaryTypes,
  image: imageSummaryTypes,
} satisfies Record<CmsSummaryRole, { has(type: string): boolean }>;

const summaryRoleErrors = {
  title: (label: string) => `Property summary title requires text-like type: ${label}`,
  image: (label: string) => `Property summary image requires image or file: ${label}`,
} satisfies Record<CmsSummaryRole, (label: string) => string>;

export function cmsSummaryRoleFits(role: CmsSummaryRole, type: string) {
  return summaryRoleEligibility[role].has(type);
}

export function cmsSummaryRoleError(role: CmsSummaryRole, type: string, label: string) {
  return cmsSummaryRoleFits(role, type) ? undefined : summaryRoleErrors[role](label);
}
