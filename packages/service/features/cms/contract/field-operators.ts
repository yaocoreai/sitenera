import {
  cmsFieldLongTextQueryOperators,
  cmsFieldNumberQueryOperators,
  cmsFieldPresenceQueryOperators,
  cmsFieldPriceQueryOperators,
  cmsFieldReferenceQueryOperators,
  cmsFieldRepeatableReferenceQueryOperators,
  cmsFieldTextQueryOperators,
  type CmsFieldQueryOperator,
} from "./field-query.ts";
import { isCmsDocumentValueType, type CmsDocumentValueType } from "./translation-projection.ts";
import { cmsValueTypeShape, isCmsLinkValueType, type CmsLinkValueTypeName, type CmsResourceValueTypeName } from "./value-resource.ts";
import type { CmsValueTypeName } from "./value-type.ts";
import type { CmsBranchValueType } from "./value-walk.ts";

type OperatorScalar = Exclude<CmsValueTypeName, CmsResourceValueTypeName | CmsBranchValueType | CmsDocumentValueType | CmsLinkValueTypeName>;

const scalarOperators = {
  text: cmsFieldTextQueryOperators,
  textarea: cmsFieldLongTextQueryOperators,
  code: cmsFieldLongTextQueryOperators,
  number: cmsFieldNumberQueryOperators,
  slider: cmsFieldNumberQueryOperators,
  point: [],
  points: [],
  switch: cmsFieldPresenceQueryOperators,
  date: cmsFieldNumberQueryOperators,
  time: cmsFieldNumberQueryOperators,
  datetime: cmsFieldNumberQueryOperators,
  color: cmsFieldPresenceQueryOperators,
  select: cmsFieldReferenceQueryOperators,
  json: [],
  table: cmsFieldRepeatableReferenceQueryOperators,
  price: cmsFieldPriceQueryOperators,
} as const satisfies Record<OperatorScalar, readonly CmsFieldQueryOperator[]>;

export function cmsFieldOperatorsFor(type: CmsValueTypeName): readonly CmsFieldQueryOperator[] {
  const shape = cmsValueTypeShape(type);
  if (shape.walk !== "none" || isCmsDocumentValueType(type)) return [];
  if (isCmsLinkValueType(type) || (shape.resource !== null && shape.many)) return cmsFieldRepeatableReferenceQueryOperators;
  if (shape.resource) return cmsFieldReferenceQueryOperators;
  if (!Object.hasOwn(scalarOperators, type)) throw new Error(`CMS ${type} query operators are not registered`);
  return scalarOperators[type as OperatorScalar];
}
