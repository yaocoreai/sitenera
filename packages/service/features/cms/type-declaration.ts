import {
  cmsFieldReferenceQueryOperators,
  cmsFieldRepeatableReferenceQueryOperators,
  type CmsFieldQueryOperator,
} from "@service/features/cms/contract/field-query.ts";
import type { CmsFieldValueKind, CmsFieldStorageKind } from "@service/features/cms/contract/field-storage.ts";
import type { CmsSummaryRole } from "@service/features/cms/contract/summary-role.ts";
import type { CmsTranslationProjection } from "@service/features/cms/contract/translation-projection.ts";
import type { CmsValueWalk } from "@service/features/cms/contract/value-walk.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { JsonValue } from "@platform/schema/index.ts";

import type { CmsRefResolver } from "./page/ref-type.ts";
import {
  buildCmsValueBehavior,
  cmsEmbedFact,
  type CmsEmbed,
  type CmsValueBehavior,
  type CmsValueRelease,
} from "./value/behavior.ts";
import type { CmsResourceDescriptor } from "./value/resources.ts";
import type { ValueTypeNode } from "./value/types.ts";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";

type FieldControl = "input" | "range" | "asset" | "module";
type FieldBody = "row" | "object";

export type CmsFieldReference = Readonly<{
  resourceType: string;
  get(database: Database, siteId: string, id: string): Promise<JsonValue | null>;
  list(
    database: Database,
    siteId: string,
    ids: readonly string[],
    referenceModuleId?: string | null,
  ): Promise<readonly JsonValue[]>;
}>;

export type CmsValueRole = "scalar" | "walk" | "inline" | "reference";

type ValueHooks = Readonly<{
  release: CmsValueRelease;
  invalid: string;
  schema?: CmsValueBehavior["schema"];
  normalize?: CmsValueBehavior["normalize"];
  read?: CmsValueBehavior["read"];
  textOf?: CmsValueBehavior["textOf"];
}>;

type CheckedValueHooks = ValueHooks & Readonly<{ validate: CmsValueBehavior["validate"] }>;

export type CmsScalarValueInput = CheckedValueHooks & Readonly<{
  role: "scalar";
  translation: CmsTranslationProjection;
  localizable: boolean;
  storage?: CmsFieldStorageKind;
  textKind?: "string" | "text";
  operators?: readonly CmsFieldQueryOperator[];
  sortable?: boolean;
  aggregatable?: boolean;
  scale?: number;
  namesEntry?: boolean;
  canonical?: boolean;
  jsonRow?: boolean;
  trimText?: boolean;
  optionSchema?: boolean;
  hasSchema?: boolean;
}>;

export type CmsWalkValueInput = CheckedValueHooks & Readonly<{
  role: "walk";
  walk: Exclude<CmsValueWalk, "none">;
}>;

export type CmsInlineValueInput = ValueHooks & Readonly<{
  role: "inline";
  many: boolean;
  item: string | null;
  accept(value: unknown, node: ValueTypeNode): boolean;
}>;

export type CmsReferenceValueInput = ValueHooks & Readonly<{
  role: "reference";
  resource: string;
  many: boolean;
  item: string | null;
  accept(value: unknown, node: ValueTypeNode): boolean;
  idListReference?: (fieldReference: string) => string | undefined;
  reference: CmsFieldReference;
}>;

export type CmsValueInput = CmsScalarValueInput | CmsWalkValueInput | CmsInlineValueInput | CmsReferenceValueInput;

export type CmsValueColumn = Readonly<{
  storage: CmsFieldStorageKind;
  sqlType: "TEXT" | "REAL" | "INTEGER";
  query: "value" | "extract" | "index" | "none";
  extract?: "$.content";
  scale?: number;
}>;

export type CmsValueSpec = Readonly<{
  name: string;
  role: CmsValueRole;
  resource: string | null;
  many: boolean;
  item: string | null;
  walk: CmsValueWalk;
  translation: CmsTranslationProjection;
  storage: CmsFieldStorageKind;
  column: CmsValueColumn;
  idListReference?: CmsReferenceValueInput["idListReference"];
  valueKind: CmsFieldValueKind;
  operators: readonly CmsFieldQueryOperator[];
  sortable: boolean;
  aggregatable: boolean;
  namesEntry: boolean;
  canonical: boolean;
  jsonRow: boolean;
  localizable: boolean;
  embed: CmsEmbed;
  searchable: boolean;
  control: FieldControl;
  body: FieldBody;
  summaries: readonly CmsSummaryRole[];
  trimText: boolean;
  storeCheck: boolean;
  hasSchema: boolean;
  optionSchema: boolean;
  plainText?: (value: unknown) => string;
  reference?: CmsFieldReference;
}>;

export type CmsDefinedValue = Readonly<{
  spec: CmsValueSpec;
  behavior: CmsValueBehavior;
}>;

export type CmsTypeKind = "empty" | "inline" | "public";

export type CmsTypeDeclaration = Readonly<{
  key: string;
  kind: CmsTypeKind;
  manifest: boolean;
  values: readonly CmsDefinedValue[];
  resource?: CmsResourceDescriptor;
  resolver?: CmsRefResolver;
}>;

const walkTranslations = {
  object: "fields",
  array: "array",
  tree: "tree",
} as const satisfies Record<Exclude<CmsValueWalk, "none">, CmsTranslationProjection>;

export function defineCmsValue(name: string, input: CmsValueInput): CmsDefinedValue {
  if (!/^[a-z][a-z0-9-]*$/.test(name)) throw new Error(`CMS value type ${name} is invalid`);
  const spec = resolveValue(name, input);
  const behavior = behaviorFor(input, spec);
  return { spec, behavior };
}

export function defineCmsType(input: CmsTypeDeclaration): CmsTypeDeclaration {
  if (!/^[a-z][a-z0-9-]*$/.test(input.key)) throw new Error(`CMS type ${input.key} is invalid`);
  if (!input.values.length) throw new Error(`CMS type ${input.key} provides no value types`);
  const names = new Set<string>();
  for (const value of input.values) {
    if (names.has(value.spec.name)) throw new Error(`CMS type ${input.key} lists ${value.spec.name} twice`);
    names.add(value.spec.name);
    if (input.kind === "empty" && value.spec.role !== "scalar" && value.spec.role !== "walk") {
      throw new Error(`CMS type ${input.key} cannot include ${value.spec.name}`);
    }
    if (input.kind === "inline" && value.spec.role !== "inline") throw new Error(`CMS type ${input.key} cannot include ${value.spec.name}`);
    if (input.kind === "public" && value.spec.resource !== input.key) throw new Error(`CMS type ${input.key} value ${value.spec.name} does not use its resource`);
    if (input.kind !== "public" && value.spec.resource) throw new Error(`CMS type ${input.key} cannot declare resource value ${value.spec.name}`);
  }
  for (const value of input.values) {
    if (!value.spec.many) continue;
    const item = input.values.find((entry) => entry.spec.name === value.spec.item);
    if (!value.spec.item || !item || item.spec.many) throw new Error(`CMS type ${input.key} item ${value.spec.item} must be a single value`);
  }
  if (input.kind === "public") {
    if (!input.resource || !input.resolver) throw new Error(`CMS type ${input.key} needs a resource and a resolver`);
    if (input.resource.name !== input.key || input.resolver.name !== input.key) throw new Error(`CMS type ${input.key} resource does not match its resolver`);
  } else if (input.resource || input.resolver) {
    throw new Error(`CMS type ${input.key} cannot resolve references`);
  }
  return input;
}

function resolveValue(name: string, input: CmsValueInput): CmsValueSpec {
  const role = input.role;
  const many = role === "reference" || role === "inline" ? input.many : false;
  const item = role === "reference" || role === "inline" ? input.item : null;
  const resource = role === "reference" ? input.resource : null;
  const walk: CmsValueWalk = role === "walk" ? input.walk : "none";
  const translation = translationFor(input);
  const storage = storageFor(name, input, translation);
  const embed = embedFor(input, translation);
  const jsonRow = role === "scalar" && input.jsonRow === true;
  const hasSchema = walk !== "none" || (role === "scalar" && input.hasSchema === true);
  const optionSchema = role === "scalar" && input.optionSchema === true;
  const aggregatable = role === "scalar" && input.aggregatable === true;
  const localizable = role === "walk" ? true : role === "scalar" ? input.localizable : false;
  const operators = operatorsFor(name, input, translation, resource, many);
  const scale = scaleFor(name, storage, input);
  const column = columnFor(storage, many, translation, operators, scale);
  const spec: CmsValueSpec = {
    name,
    role,
    resource,
    many,
    item,
    walk,
    translation,
    storage,
    column,
    ...(role === "reference" && many && input.idListReference ? { idListReference: input.idListReference } : {}),
    valueKind: valueKindFor(name, storage, input),
    operators,
    sortable: sortableFor(name, input, translation, resource, many, walk),
    aggregatable,
    namesEntry: role === "scalar" && input.namesEntry === true,
    canonical: role === "scalar" && input.canonical === true,
    jsonRow,
    localizable,
    embed,
    searchable: translation !== "skip",
    control: controlFor(aggregatable, resource),
    body: bodyFor(walk, embed, translation, jsonRow),
    summaries: summariesFor({ resource, many, item, name, walk, translation }),
    trimText: trimFor(name, storage, input),
    storeCheck: storage === "json" && !hasSchema && !optionSchema && !(many && item),
    hasSchema,
    optionSchema,
    ...plainTextField(translation, jsonRow, walk),
    ...(role === "reference" ? { reference: input.reference } : {}),
  };
  if ((spec.searchable || spec.localizable) && !spec.plainText) throw new Error(`CMS ${name} requires plain text`);
  if (spec.body === "object" && spec.operators.length) throw new Error(`CMS ${name} object body cannot declare operators`);
  if (spec.storage === "refId" && !spec.reference) throw new Error(`CMS ${name} requires a reference`);
  if (spec.many && spec.sortable) throw new Error(`CMS ${name} repeatable type cannot be sortable`);
  return spec;
}

function columnFor(storage: CmsFieldStorageKind, many: boolean, translation: CmsTranslationProjection, operators: readonly CmsFieldQueryOperator[], scale: number | undefined): CmsValueColumn {
  const sqlType = many ? "TEXT" : storage === "real" ? "REAL" : storage === "integer" || storage === "boolean" ? "INTEGER" : "TEXT";
  const scaled = scale === undefined ? {} : { scale };
  if (storage === "refId" && many) return { storage, sqlType, query: "index", ...scaled };
  if (translation === "code") return { storage, sqlType, query: "extract", extract: "$.content", ...scaled };
  if (operators.some((operator) => operator !== "exists")) return { storage, sqlType, query: "value", ...scaled };
  return { storage, sqlType, query: "none", ...scaled };
}

function scaleFor(name: string, storage: CmsFieldStorageKind, input: CmsValueInput): number | undefined {
  const scale = input.role === "scalar" ? input.scale : undefined;
  if (storage !== "integer") {
    if (scale !== undefined) throw new Error(`CMS ${name} scale is not used`);
    return undefined;
  }
  if (scale === undefined || !Number.isInteger(scale) || scale < 10 || 10 ** Math.round(Math.log10(scale)) !== scale) throw new Error(`CMS ${name} scale is invalid`);
  return scale;
}

function translationFor(input: CmsValueInput): CmsTranslationProjection {
  if (input.role === "walk") return walkTranslations[input.walk];
  if (input.role === "scalar") return input.translation;
  return "skip";
}

function storageFor(name: string, input: CmsValueInput, translation: CmsTranslationProjection): CmsFieldStorageKind {
  if (input.role === "reference") return "refId";
  if (input.role === "walk" || input.role === "inline") return "json";
  if (translation === "document") return "json";
  if (translation === "string") return "text";
  if (!input.storage) throw new Error(`CMS ${name} storage is not declared`);
  return input.storage;
}

function valueKindFor(name: string, storage: CmsFieldStorageKind, input: CmsValueInput): CmsFieldValueKind {
  if (storage === "refId") return "reference";
  if (storage === "real" || storage === "integer") return "real";
  if (storage === "boolean") return "boolean";
  if (storage === "json") return "json";
  if (input.role !== "scalar" || (input.textKind !== "string" && input.textKind !== "text")) throw new Error(`CMS ${name} text value kind is not declared`);
  return input.textKind;
}

function operatorsFor(name: string, input: CmsValueInput, translation: CmsTranslationProjection, resource: string | null, many: boolean): readonly CmsFieldQueryOperator[] {
  if (input.role === "walk" || translation === "document") return [];
  if (input.role === "inline" || (resource && many)) return cmsFieldRepeatableReferenceQueryOperators;
  if (resource) return cmsFieldReferenceQueryOperators;
  if (input.role !== "scalar" || !input.operators) throw new Error(`CMS ${name} query operators are not declared`);
  return input.operators;
}

function sortableFor(name: string, input: CmsValueInput, translation: CmsTranslationProjection, resource: string | null, many: boolean, walk: CmsValueWalk) {
  if (many || walk !== "none" || input.role === "inline") return false;
  if (translation === "document" || translation === "json") return false;
  if (translation === "string" || resource) return true;
  if (input.role !== "scalar" || input.sortable === undefined) throw new Error(`CMS ${name} sort is not declared`);
  return input.sortable;
}

function embedFor(input: CmsValueInput, translation: CmsTranslationProjection): CmsEmbed {
  if (input.role === "reference") return "column";
  if (input.role === "walk") return "structured";
  if (input.role === "inline") return "inline";
  if (translation === "document") return "editor";
  return "none";
}

function controlFor(aggregatable: boolean, resource: string | null): FieldControl {
  if (aggregatable) return "range";
  if (resource === "asset") return "asset";
  if (resource === "module") return "module";
  return "input";
}

function bodyFor(walk: CmsValueWalk, embed: CmsEmbed, translation: CmsTranslationProjection, jsonRow: boolean): FieldBody {
  if (walk !== "none" || cmsEmbedFact(embed).editor) return "object";
  if (translation === "json" && !jsonRow) return "object";
  return "row";
}

function summariesFor(spec: Readonly<{ resource: string | null; many: boolean; item: string | null; name: string; walk: CmsValueWalk; translation: CmsTranslationProjection }>): readonly CmsSummaryRole[] {
  const roles: CmsSummaryRole[] = [];
  if (!spec.resource && spec.walk === "none" && spec.translation !== "json" && spec.translation !== "skip" && (spec.translation === "document" || spec.translation === "string")) {
    roles.push("title");
  }
  const kind = spec.item ?? spec.name;
  if (spec.resource === "asset" && !spec.many && (kind === "file" || kind === "image")) roles.push("image");
  return roles;
}

function trimFor(name: string, storage: CmsFieldStorageKind, input: CmsValueInput) {
  if (storage !== "text") return true;
  if (input.role !== "scalar" || input.trimText === undefined) throw new Error(`CMS ${name} text trim is not declared`);
  return input.trimText;
}

function behaviorFor(input: CmsValueInput, spec: CmsValueSpec): CmsValueBehavior {
  const validate = input.role === "reference" || input.role === "inline"
    ? (value: unknown, node: ValueTypeNode) => spec.many ? Array.isArray(value) && value.every((item) => input.accept(item, node)) : input.accept(value, node)
    : input.role === "scalar" || input.role === "walk" ? input.validate : () => false;
  return buildCmsValueBehavior({
    embed: spec.embed,
    many: spec.many,
    item: spec.item,
    resource: spec.resource,
    walk: spec.walk,
    hasSchema: spec.hasSchema,
    optionSchema: spec.optionSchema,
    storeCheck: spec.storeCheck,
    trimText: spec.trimText,
    release: input.release,
    invalid: input.invalid,
    validate,
    ...(input.schema ? { schema: input.schema } : {}),
    ...(input.normalize ? { normalize: input.normalize } : {}),
    ...(input.read ? { read: input.read } : {}),
    ...(input.textOf ? { textOf: input.textOf } : {}),
  });
}

function plainTextField(translation: CmsTranslationProjection, jsonRow: boolean, walk: CmsValueWalk): { plainText?: (value: unknown) => string } {
  if (translation === "string") return { plainText: plainString };
  if (translation === "code") return { plainText: codeText };
  if (translation === "document") return { plainText: stripMarkup };
  if (walk !== "none") return { plainText: collectStrings };
  if (translation === "json") return { plainText: jsonRow ? tableText : collectStrings };
  return {};
}

function plainString(value: unknown) {
  return typeof value === "string" ? value : "";
}

function codeText(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return "";
  const content = (value as { content?: unknown }).content;
  return typeof content === "string" ? content : "";
}

function stripMarkup(value: unknown) {
  const source = editorText(value);
  return source.replace(/<[^>]*>/g, " ");
}

function editorText(value: unknown) {
  if (typeof value === "string") return value;
  if (!value || typeof value !== "object" || !("content" in value)) return "";
  const content = value.content;
  if (typeof content !== "string") return collectStrings(content);
  return (value as { kind?: unknown }).kind === "markdown"
    ? stripMarkdownAssetTokens(content)
    : content;
}

function stripMarkdownAssetTokens(content: string) {
  const ranges: Array<[number, number, number?, number?]> = [];
  collectMarkdownTokenRanges(markdownReferenceParser.parse(content) as MarkdownTokenTree, ranges);
  ranges.sort((left, right) => right[0] - left[0]);
  let next = content;
  for (const [start, end, labelStart, labelEnd] of ranges) {
    const label = labelStart !== undefined && labelEnd !== undefined ? content.slice(labelStart, labelEnd) : " ";
    next = `${next.slice(0, start)}${label}${next.slice(end)}`;
  }
  return next;
}

function tableText(value: unknown) {
  if (!Array.isArray(value)) return "";
  return value.map((row) => Array.isArray(row) ? row.filter((cell) => typeof cell === "string").join(" ") : "").join(" ");
}

function collectStrings(value: unknown): string {
  const parts: string[] = [];
  walkStrings(value, parts);
  return parts.join(" ");
}

function isMarkdownPlainTextDocument(value: unknown): value is { kind: "markdown"; content: string } {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value) && (value as { kind?: unknown }).kind === "markdown" && typeof (value as { content?: unknown }).content === "string";
}

function walkStrings(value: unknown, parts: string[]) {
  if (typeof value === "string") {
    parts.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) walkStrings(item, parts);
    return;
  }
  if (isMarkdownPlainTextDocument(value)) {
    parts.push(stripMarkup(value));
    return;
  }
  if (value && typeof value === "object") {
    for (const item of Object.values(value)) walkStrings(item, parts);
  }
}

const markdownReferenceParser = unified().use(remarkParse).use(remarkGfm);
const markdownAssetDestination = /^cms-ref:[A-Za-z0-9_-]+$/;

type MarkdownTokenTree = {
  type?: string;
  url?: unknown;
  children?: MarkdownTokenTree[];
  position?: { start?: { offset?: number }; end?: { offset?: number } };
};

function collectMarkdownTokenRanges(node: MarkdownTokenTree, ranges: Array<[number, number, number?, number?]>) {
  const start = node.position?.start?.offset;
  const end = node.position?.end?.offset;
  if ((node.type === "link" || node.type === "image" || node.type === "definition") && typeof node.url === "string" && markdownAssetDestination.test(node.url) && start !== undefined && end !== undefined) {
    ranges.push(node.type === "link" && node.url.startsWith("cms-ref:link-")
      ? [start, end, node.children?.[0]?.position?.start?.offset, node.children?.at(-1)?.position?.end?.offset]
      : [start, end]);
    return;
  }
  for (const child of node.children ?? []) collectMarkdownTokenRanges(child, ranges);
}
