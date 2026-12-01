import type { AppFormValidationIssue } from '@admin/common/form/types';
import { cmsSettingTypes, type CmsSettingType, type SettingField, type ValueTypeNode } from '@admin/features/cms/theme/data/settings';
import { cmsValueTypeShape, type CmsListedValueTypeName, type CmsResourceValueTypeName } from '../contract/value-resource.ts';
import type { CmsBranchValueType } from '../contract/value-walk.ts';
import { isHtmlEditorDocument, isMarkdownEditorDocument, isReferenceFreeEditorDocument, isRichTextEditorDocument, normalizeHtmlDocument, normalizeMarkdownDocument, normalizeRichTextDocument, preparedHtmlReferenceKeys, preparedMarkdownReferenceKeys, preparedRichTextHasContent, preparedRichTextReferenceKeys, usedRichTextReferenceKeys } from './editor-document';
import { markdownReferenceKeys } from '@admin/common/editor/markdown/assets';
import { readPriceAmount } from './price';
import { isPoint, isPointArea, isPoints } from "../contract/point.ts";
import { cmsSliderRange, isCmsSliderValue } from '../contract/slider.ts';
import { isCmsValueProjection, type CmsJsonValueType, type CmsStringValueType } from '../contract/translation-projection.ts';
import { isParagraphSetting } from '../contract/setting-content.ts';
import { t } from "@admin/common/i18n";

type ValueCheck = (field: SettingField, value: unknown, path: string, issues: AppFormValidationIssue[]) => void;

const skipValue: ValueCheck = () => {};

function textBounds(field: SettingField, value: unknown, path: string, issues: AppFormValidationIssue[]) {
  if (typeof value !== "string") return;
  if (field.minLength !== undefined && value.length < field.minLength) issues.push({ path, message: t("{label} must contain at least {minLength} characters", { label: field.label, minLength: field.minLength }), type: 'minLength' });
  if (field.maxLength !== undefined && value.length > field.maxLength) issues.push({ path, message: t("{label} must contain at most {maxLength} characters", { label: field.label, maxLength: field.maxLength }), type: 'maxLength' });
  if (field.pattern && !matchesPattern(value, field.pattern)) issues.push({ path, message: t("{label} has an invalid format", { label: field.label }), type: 'pattern' });
}

function numberBounds(field: SettingField, value: unknown, path: string, issues: AppFormValidationIssue[]) {
  if (typeof value !== "number") return;
  if (field.min !== undefined && value < field.min) issues.push({ path, message: t("{label} must be at least {min}", { label: field.label, min: field.min }), type: 'min' });
  if (field.max !== undefined && value > field.max) issues.push({ path, message: t("{label} must be at most {max}", { label: field.label, max: field.max }), type: 'max' });
}

function sliderBounds(field: SettingField, value: unknown, path: string, issues: AppFormValidationIssue[]) {
  const range = cmsSliderRange(field);
  if (!range) {
    issues.push({ path, message: t("{label} has an invalid slider range", { label: field.label }), type: 'value' });
    return;
  }
  if (typeof value !== "number") return;
  if (value < range.min) issues.push({ path, message: t("{label} must be at least {min}", { label: field.label, min: range.min }), type: 'min' });
  else if (value > range.max) issues.push({ path, message: t("{label} must be at most {max}", { label: field.label, max: range.max }), type: 'max' });
  else if (!isCmsSliderValue(value, range)) issues.push({ path, message: t("{label} must follow the slider step", { label: field.label }), type: 'step' });
}

function pointBounds(field: SettingField, value: unknown, path: string, issues: AppFormValidationIssue[]) {
  const list = field.type === "points";
  const validate = list ? isPoints : isPoint;
  let message: string;
  if (!isPointArea(field.area)) message = "{label} has an invalid point area";
  else if (value == null) return;
  else if (validate(value)) {
    if (list && Array.isArray(value) && (value.length > 0 || !field.required)) collectionBounds(field, value, path, issues);
    return;
  } else message = list
    ? "{label} must contain points with X and Y between 0 and 100"
    : "{label} must have X and Y between 0 and 100";
  issues.push({ path, message: t(message, { label: field.label }), type: "value" });
}

function collectionBounds(field: SettingField, value: unknown, path: string, issues: AppFormValidationIssue[]) {
  const length = Array.isArray(value) ? value.length : 0;
  const minimum = Math.max(field.required ? 1 : 0, field.minItems ?? 0);
  if (length < minimum) issues.push({ path, message: (minimum === 1 ? t("{label} requires at least 1 item", { label: field.label }) : t("{label} requires at least {minimum} items", { label: field.label, minimum: minimum })), type: 'minItems' });
  if (field.maxItems !== undefined && length > field.maxItems) issues.push({ path, message: t("{label} allows at most {maxItems} items", { label: field.label, maxItems: field.maxItems }), type: 'maxItems' });
}

type DocumentCheck = { hasContent: boolean; referencesOk: boolean; content: string };

const documentChecks = new WeakMap<object, DocumentCheck>();

function cachedDocument(value: unknown, read: (value: unknown) => DocumentCheck) {
  if (!value || typeof value !== "object") return read(value);
  const cached = documentChecks.get(value);
  if (cached) return cached;
  const check = read(value);
  documentChecks.set(value, check);
  return check;
}

function documentCheck(content: string, referencesOk: boolean, readContent: () => boolean): DocumentCheck {
  let ready = false;
  let hasContent = false;
  return {
    content,
    referencesOk,
    get hasContent() {
      if (!ready) {
        hasContent = readContent();
        ready = true;
      }
      return hasContent;
    },
  };
}

function htmlDocumentCheck(value: unknown) {
  return cachedDocument(value, (input) => {
    const known = preparedHtmlReferenceKeys(input);
    if (known && isHtmlEditorDocument(input)) {
      return documentCheck(input.content, hasExactReferences(input.references, known), () => hasHtmlContent(input.content));
    }
    const document = normalizeHtmlDocument(input);
    const used = document.content.includes("data-cms-ref")
      ? new Set([...document.content.matchAll(/\bdata-cms-ref=(?:"([A-Za-z0-9_-]+)"|'([A-Za-z0-9_-]+)')/g)].map((match) => match[1] ?? match[2]!))
      : new Set<string>();
    return documentCheck(document.content, hasExactReferences(document.references, used), () => hasHtmlContent(document.content));
  });
}

function markdownDocumentCheck(value: unknown) {
  return cachedDocument(value, (input) => {
    const known = preparedMarkdownReferenceKeys(input);
    if (known && isMarkdownEditorDocument(input)) {
      return documentCheck(input.content, hasExactReferences(input.references, known), () => hasMarkdownContent(input.content));
    }
    const document = normalizeMarkdownDocument(input);
    const used = markdownReferenceKeys(document.content);
    return documentCheck(document.content, hasExactReferences(document.references, used), () => hasMarkdownContent(document.content));
  });
}

function richDocumentCheck(value: unknown) {
  return cachedDocument(value, (input) => {
    if (isReferenceFreeEditorDocument(input) && isRichTextEditorDocument(input)) {
      return documentCheck("", true, richTextContent(input, input.content));
    }
    const known = preparedRichTextReferenceKeys(input);
    if (known && isRichTextEditorDocument(input)) {
      return documentCheck("", hasExactReferences(input.references, known), richTextContent(input, input.content));
    }
    const document = normalizeRichTextDocument(input);
    const used = usedRichTextReferenceKeys(document.content);
    return documentCheck("", hasExactReferences(document.references, used), richTextContent(input, document.content));
  });
}

function htmlReferences(field: SettingField, value: unknown, path: string, issues: AppFormValidationIssue[]) {
  if (!htmlDocumentCheck(value).referencesOk) issues.push({ path, message: t("{label} contains unresolved CMS references", { label: field.label }), type: 'references' });
}

function markdownReferences(field: SettingField, value: unknown, path: string, issues: AppFormValidationIssue[]) {
  const document = markdownDocumentCheck(value);
  textBounds(field, document.content, path, issues);
  if (!document.referencesOk) issues.push({ path, message: t("{label} contains unresolved CMS references", { label: field.label }), type: 'references' });
}

function richReferences(field: SettingField, value: unknown, path: string, issues: AppFormValidationIssue[]) {
  if (!richDocumentCheck(value).referencesOk) issues.push({ path, message: t("{label} contains unresolved CMS references", { label: field.label }), type: 'references' });
}

type ValidationScalarType = Exclude<CmsSettingType, CmsListedValueTypeName | CmsResourceValueTypeName | CmsBranchValueType | CmsStringValueType>;

const walkValueChecks = {
  object: (field, value, path, issues) => {
    if (isRecord(value)) issues.push(...validateCmsSettingValues(field.fields ?? [], value, path));
  },
  array: (field, value, path, issues) => {
    collectionBounds(field, value, path, issues);
    if (!Array.isArray(value)) return;
    value.forEach((item, index) => {
      if (!isRecord(item) || item.id !== String(index + 1)) issues.push({ path: `${path}.${index}.id`, message: t("{label} item id must match its position", { label: field.label }), type: 'id' });
      if (isRecord(item)) issues.push(...validateCmsSettingValues(field.items?.fields ?? [], item, `${path}.${index}`));
    });
  },
  tree: (field, value, path, issues) => {
    collectionBounds(field, value, path, issues);
    if (Array.isArray(value)) issues.push(...validateTreeSettingNodes(field, value, path));
  },
} satisfies Record<CmsBranchValueType, ValueCheck>;

const scalarValueChecks = {
  number: numberBounds,
  slider: sliderBounds,
  point: pointBounds,
  points: pointBounds,
  code: (field, value, path, issues) => {
    if (isRecord(value) && (typeof value.language !== "string" || typeof value.content !== "string" || (field.languages?.length && !field.languages.includes(value.language)))) {
      issues.push({ path, message: t("{label} uses an unsupported language or content", { label: field.label }), type: 'value' });
    }
  },
  select: (field, value, path, issues) => {
    const supported = [field.options, field.legacyOptions].some((options) =>
      Array.isArray(options) && options.some((option) => option.value === value),
    );
    if (!supported) issues.push({ path, message: t("{label} has an unsupported option", { label: field.label }), type: 'value' });
  },
  price: (field, value, path, issues) => {
    if (value !== undefined && value !== null && !isStoredPrice(value)) issues.push({ path, message: t("{label} is invalid", { label: field.label }), type: 'value' });
  },
  html: htmlReferences,
  markdown: markdownReferences,
  rich: richReferences,
  table: collectionBounds,
  switch: skipValue,
  color: skipValue,
  date: skipValue,
  time: skipValue,
  datetime: skipValue,
  json: skipValue,
  link: skipValue,
  paragraph: skipValue,
} satisfies Record<ValidationScalarType, ValueCheck>;

const valueChecks = {} as Record<CmsSettingType, ValueCheck>;
for (const type of cmsSettingTypes) {
  const shape = type === "paragraph" ? undefined : cmsValueTypeShape(type);
  const walk = shape?.walk;
  valueChecks[type] = shape?.many && walk === "none"
    ? collectionBounds
    : walk && walk !== "none"
      ? walkValueChecks[walk]
      : isCmsValueProjection(type, "string")
        ? textBounds
        : shape?.resource
          ? skipValue
          : scalarValueChecks[type as ValidationScalarType];
}

const filled: (field: SettingField, value: unknown) => boolean = () => false;
type EmptyCheck = (field: SettingField, value: unknown) => boolean;
type EmptyScalarType = Exclude<ValidationScalarType, CmsJsonValueType>;
const scalarEmptyWhenPresent = {
  price: (_field: SettingField, value: unknown) => readPriceAmount(value) === undefined,
  code: (_field: SettingField, value: unknown) => isRecord(value) ? typeof value.content !== "string" || !value.content.trim() : false,
  html: (_field: SettingField, value: unknown) => !htmlDocumentCheck(value).hasContent,
  markdown: (_field: SettingField, value: unknown) => !markdownDocumentCheck(value).hasContent,
  rich: (_field: SettingField, value: unknown) => !richDocumentCheck(value).hasContent,
  number: filled,
  slider: filled,
  point: filled,
  points: filled,
  switch: filled,
  select: filled,
  color: filled,
  date: filled,
  time: filled,
  datetime: filled,
  link: filled,
  paragraph: filled,
} satisfies Record<EmptyScalarType, EmptyCheck>;

const emptyWhenPresent = {} as Record<CmsSettingType, EmptyCheck>;
for (const type of cmsSettingTypes) {
  const shape = type === "paragraph" ? undefined : cmsValueTypeShape(type);
  emptyWhenPresent[type] = isCmsValueProjection(type, "string") || isCmsValueProjection(type, "json") || shape?.resource || shape?.many || (shape && shape.walk !== "none")
    ? filled
    : scalarEmptyWhenPresent[type as EmptyScalarType];
}

const noValidationIssues: AppFormValidationIssue[] = [];
const validationIssueLists: AppFormValidationIssue[][] = [];

export function validateCmsSettingValues(fields: readonly SettingField[], values: Record<string, unknown>, prefix = ''): AppFormValidationIssue[] {
  const issues = validationIssueLists.pop() ?? [];
  try {
    for (const field of fields) {
      if (isParagraphSetting(field)) continue;
      const path = prefix ? `${prefix}.${field.id}` : field.id;
      const value = readValue(values, field.id);
      checkRequired(field, value, path, issues);
      valueChecks[field.type]?.(field, value, path, issues);
    }
    if (issues.length === 0) return noValidationIssues;
    if (issues.length === 1) return [issues[0]!];
    return deduplicate(issues);
  } finally {
    issues.length = 0;
    validationIssueLists.push(issues);
  }
}

export function validateNestedPointValues(schema: ValueTypeNode, value: unknown, path: string, label: string): AppFormValidationIssue[] {
  const issues: AppFormValidationIssue[] = [];

  function visitFields(node: ValueTypeNode, current: unknown, parent: string) {
    if (!isRecord(current)) return;
    for (const field of node.fields ?? []) {
      visit(field, current[field.key], `${parent}.${field.key}`, field.label ?? field.key, field.required);
    }
  }

  function visit(node: ValueTypeNode, current: unknown, name: string, title: string, required = false) {
    if (node.type === "point" || node.type === "points") {
      const field: SettingField = {
        type: node.type, id: name, label: title, required, default: undefined,
        area: node.area, minItems: node.minItems, maxItems: node.maxItems,
      };
      checkRequired(field, current, name, issues);
      pointBounds(field, current, name, issues);
    } else if (node.type === "object") {
      visitFields(node, current, name);
    } else if (Array.isArray(current)) {
      if (node.type === "array" && node.items) {
        const item = node.items;
        current.forEach((entry, index) => visit(item, entry, `${name}.${index}`, title, entry == null));
      } else if (node.type === "tree") {
        current.forEach((entry, index) => {
          const itemPath = `${name}.${index}`;
          visitFields(node, entry, itemPath);
          if (isRecord(entry)) visit(node, entry.children, `${itemPath}.children`, title);
        });
      }
    }
  }

  visit(schema, value, path, label);
  return issues;
}

function checkRequired(field: SettingField, value: unknown, path: string, issues: AppFormValidationIssue[]) {
  if (field.required && isEmpty(field, value)) issues.push({ path, message: t("{label} is required", { label: field.label }), type: 'required' });
}

function isEmpty(field: SettingField, value: unknown) {
  if (value === null || value === undefined || value === '') return true;
  if (Array.isArray(value)) return value.length === 0;
  const present = emptyWhenPresent[field.type];
  return present ? present(field, value) : false;
}

function validateTreeSettingNodes(field: SettingField, nodes: readonly unknown[], path: string, depth = 1): AppFormValidationIssue[] {
  if (field.maxDepth !== undefined && depth > field.maxDepth) {
    return nodes.length ? [{ path, message: t("{label} exceeds the depth limit", { label: field.label }), type: 'maxDepth' }] : [];
  }
  return nodes.flatMap((node, index) => {
    const nodePath = `${path}.${index}`;
    const issues: AppFormValidationIssue[] = [];
    if (!isRecord(node) || node.id !== String(index + 1)) issues.push({ path: `${nodePath}.id`, message: t("{label} node id must match its position", { label: field.label }), type: 'id' });
    if (!isRecord(node)) return issues;
    issues.push(...validateCmsSettingValues(field.fields ?? [], node, nodePath));
    if (Array.isArray(node.children)) issues.push(...validateTreeSettingNodes(field, node.children, `${nodePath}.children`, depth + 1));
    return issues;
  });
}
const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const isStoredPrice = (value: unknown) => readPriceAmount(value) !== undefined;
const readValue = (values: Record<string, unknown>, path: string) => {
  if (!path.includes('.')) return values[path];
  return path.split('.').reduce<unknown>((current, key) => isRecord(current) ? current[key] : undefined, values);
};
const deduplicate = (issues: AppFormValidationIssue[]) => [...new Map(issues.map((issue) => [`${String(issue.path)}:${issue.type}`, issue])).values()];
const hasExactReferences = (references: readonly Readonly<{ key: string }>[], used: ReadonlySet<string>) => references.length === used.size && references.every((reference) => used.has(reference.key));
const matchesPattern = (value: string, pattern: string) => { try { return new RegExp(`^(?:${pattern})$`).test(value); } catch { return false; } };
const hasHtmlContent = (value: string) => /<(?:img|video|audio|iframe|table|hr)\b/i.test(value) || value.replace(/<[^>]*>/g, '').replace(/&nbsp;|&#160;/gi, ' ').trim().length > 0;
const hasMarkdownContent = (value: string) => /cms-ref:[A-Za-z0-9_-]+/.test(value) || value.trim().length > 0;
function richTextContent(input: unknown, nodes: ReturnType<typeof normalizeRichTextDocument>['content']) {
  const known = preparedRichTextHasContent(input);
  return () => known ?? hasRichTextContent(nodes);
}

function hasRichTextContent(nodes: ReturnType<typeof normalizeRichTextDocument>['content']): boolean {
  for (let index = 0; index < nodes.length; index += 1) {
    const node = nodes[index]!;
    if (typeof node.props?.referenceKey === 'string') return true;
    if (Array.isArray(node.content)) {
      for (let inlineIndex = 0; inlineIndex < node.content.length; inlineIndex += 1) {
        const inline = node.content[inlineIndex]!;
        if (inline.type === 'text' ? Boolean(inline.text?.trim()) : typeof inline.referenceKey === 'string') return true;
      }
    }
    if (node.type === 'horizontalRule' || node.type === 'table') return true;
    if (node.children && hasRichTextContent(node.children)) return true;
  }
  return false;
}
