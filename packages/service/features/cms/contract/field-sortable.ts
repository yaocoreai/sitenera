import type { CmsBranchValueType } from "./value-walk.ts";
import { isCmsDocumentValueType, isCmsValueProjection, type CmsDocumentValueType, type CmsJsonValueType, type CmsStringValueType } from "./translation-projection.ts";
import { cmsValueTypeShape, isCmsLinkValueType, type CmsLinkValueTypeName, type CmsResourceValueTypeName } from "./value-resource.ts";
import type { CmsValueTypeName } from "./value-type.ts";

type SortScalar = Exclude<CmsValueTypeName, CmsBranchValueType | CmsDocumentValueType | CmsJsonValueType | CmsLinkValueTypeName | CmsStringValueType | CmsResourceValueTypeName>;

const scalarSortable = {
  code: true,
  number: true,
  slider: true,
  point: false,
  points: false,
  switch: true,
  select: true,
  color: true,
  date: true,
  time: true,
  datetime: true,
  price: true,
} as const satisfies Record<SortScalar, boolean>;

export function cmsValueTypeSortable(type: CmsValueTypeName): boolean {
  const shape = cmsValueTypeShape(type);
  if (shape.many || shape.walk !== "none") return false;
  if (isCmsDocumentValueType(type) || isCmsValueProjection(type, "json") || isCmsLinkValueType(type)) return false;
  if (isCmsValueProjection(type, "string") || shape.resource) return true;
  if (!Object.hasOwn(scalarSortable, type)) throw new Error(`CMS ${type} sort is not registered`);
  return scalarSortable[type as SortScalar];
}
