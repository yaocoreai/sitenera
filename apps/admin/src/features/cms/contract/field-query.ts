export const cmsFieldQueryOperatorNames = [
  "eq",
  "ne",
  "in",
  "notIn",
  "lt",
  "lte",
  "gt",
  "gte",
  "prefix",
  "suffix",
  "contains",
  "between",
  "exists",
] as const;

export type CmsFieldQueryOperator = (typeof cmsFieldQueryOperatorNames)[number];

export const cmsFieldTextQueryOperators = ["eq", "ne", "in", "notIn", "contains", "prefix", "suffix", "exists"] as const satisfies readonly CmsFieldQueryOperator[];
export const cmsFieldLongTextQueryOperators = ["eq", "ne", "contains", "prefix", "suffix", "exists"] as const satisfies readonly CmsFieldQueryOperator[];
export const cmsFieldNumberQueryOperators = ["eq", "ne", "in", "notIn", "gt", "gte", "lt", "lte", "between", "exists"] as const satisfies readonly CmsFieldQueryOperator[];
export const cmsFieldPriceQueryOperators = ["eq", "ne", "gt", "gte", "lt", "lte", "between", "exists"] as const satisfies readonly CmsFieldQueryOperator[];
export const cmsFieldReferenceQueryOperators = ["eq", "ne", "in", "notIn", "exists"] as const satisfies readonly CmsFieldQueryOperator[];
export const cmsFieldRepeatableReferenceQueryOperators = ["contains", "exists"] as const satisfies readonly CmsFieldQueryOperator[];
export const cmsFieldPresenceQueryOperators = ["eq", "ne", "exists"] as const satisfies readonly CmsFieldQueryOperator[];
