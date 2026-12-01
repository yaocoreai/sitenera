import { CmsValidationError } from "../shared.ts";
import { canonicalStoredText } from "./fixed-codec.ts";
import { cmsFieldType } from "../type-registry.ts";
import { cmsValueBehavior } from "../value/behavior.ts";

import type { CmsFieldQueryOperator as FieldQueryOperator } from "../contract/field-query.ts";

export function skipsCanonicalComparison(operator: string) {
  return operator === "prefix" || operator === "suffix" || operator === "contains";
}

type QueryComparison = (column: string, value: unknown, parameters: unknown[], type: string | undefined, numeric: boolean) => string;

const queryComparisons = {
  eq: (column, value, parameters, type) => absentParent(column, value, "entry.parent_entry_id is null") ?? scalarComparison(column, "eq", "=", value, parameters, type),
  ne: (column, value, parameters, type) => absentParent(column, value, "entry.parent_entry_id is not null") ?? scalarComparison(column, "ne", "<>", value, parameters, type),
  gt: (column, value, parameters, type) => scalarComparison(column, "gt", ">", value, parameters, type),
  gte: (column, value, parameters, type) => scalarComparison(column, "gte", ">=", value, parameters, type),
  lt: (column, value, parameters, type) => scalarComparison(column, "lt", "<", value, parameters, type),
  lte: (column, value, parameters, type) => scalarComparison(column, "lte", "<=", value, parameters, type),
  in: (column, value, parameters, type, numeric) => listComparison(column, "in", "in", "entry.parent_entry_id is null", "or", value, parameters, type, numeric),
  notIn: (column, value, parameters, type, numeric) => listComparison(column, "notIn", "not in", "entry.parent_entry_id is not null", "and", value, parameters, type, numeric),
  between(column, value, parameters, type) {
    if (!Array.isArray(value) || value.length !== 2 || value.some((item) => item == null)) throw new CmsValidationError("Invalid between filter");
    parameters.push(sqlValue("between", value[0], type), sqlValue("between", value[1], type));
    return `${column} between ? and ?`;
  },
  contains(column, value, parameters) {
    parameters.push(normalizedFilterText("contains", value));
    return `instr(lower(coalesce(${column},'')),?)>0`;
  },
  prefix(column, value, parameters) {
    parameters.push(normalizedFilterText("prefix", value));
    return `instr(lower(coalesce(${column},'')),?)=1`;
  },
  suffix(column, value, parameters) {
    const normalized = normalizedFilterText("suffix", value);
    parameters.push(normalized, normalized);
    return `substr(lower(coalesce(${column},'')),-length(?))=?`;
  },
  exists(_column, _value, _parameters, _type) {
    throw new CmsValidationError("Invalid operator exists");
  },
} satisfies Record<FieldQueryOperator, QueryComparison>;

export function cmsEntryQueryComparison(column: string, operator: string, value: unknown, parameters: unknown[], type?: string, numeric = false) {
  if (!Object.hasOwn(queryComparisons, operator)) throw new CmsValidationError(`Invalid operator ${operator}`);
  return queryComparisons[operator as FieldQueryOperator](column, value, parameters, type, numeric);
}

function absentParent(column: string, value: unknown, sql: string) {
  return column === "entry.parent_entry_id" && value == null ? sql : undefined;
}

function scalarComparison(column: string, operator: "eq" | "ne" | "gt" | "gte" | "lt" | "lte", sql: string, value: unknown, parameters: unknown[], type: string | undefined) {
  parameters.push(sqlValue(operator, value, type));
  return `${column} ${sql} ?`;
}

function listComparison(column: string, operator: "in" | "notIn", sql: string, presence: string, join: "or" | "and", value: unknown, parameters: unknown[], type: string | undefined, numeric: boolean) {
  if (!Array.isArray(value) || !value.length || value.length > 64) throw new CmsValidationError(`Invalid ${operator} filter`);
  const includesAbsentParent = column === "entry.parent_entry_id" && value.some(item => item == null);
  const candidates = includesAbsentParent ? value.filter(item => item != null) : value;
  const values = [...new Set(candidates.map(item => sqlValue(operator, item, type)))];
  if (!values.length) return presence;
  const single = values.length === 1;
  parameters.push(single ? values[0] : JSON.stringify(values));
  const projection = numeric && values.every(v => typeof v === "number") ? "cast(value as decimal(65,20))" : "value";
  const listed = `${column} ${sql} (${single ? "?" : `select ${projection} from json_each(?)`})`;
  return includesAbsentParent ? `(${presence} ${join} ${listed})` : listed;
}

function normalizedFilterText(operator: "contains" | "prefix" | "suffix", value: unknown) {
  if (typeof value !== "string") throw new CmsValidationError(`Invalid ${operator} filter`);
  return value.toLowerCase();
}

function sqlValue(operator: string, value: unknown, type?: string) {
  if (type && cmsFieldType(type).canonical && !skipsCanonicalComparison(operator)) {
    const behavior = cmsValueBehavior(type);
    if (!behavior || typeof value !== "string") throw new CmsValidationError("Invalid text filter");
    const text = behavior.trimText === false ? value : value.trim();
    if (!behavior.validate(text, { type })) throw new CmsValidationError(`Invalid ${type} filter`);
    return canonicalStoredText(type, value);
  }
  if (value !== null && typeof value === "object") throw new CmsValidationError("Invalid filter");
  return value;
}

