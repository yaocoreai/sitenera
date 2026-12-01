import { normalizePointValue, normalizePointsValue } from '../../contract/point';
import { assignFormArrayItemIds } from '@admin/common/form/object/form-list-index';
import { numberFormTreeNodes } from '@admin/common/form/tree/tree-utils';
import {
  formatAssetReference,
  formatModuleReference,
  emptyHtmlDocument,
  emptyMarkdownDocument,
  emptyRichTextDocument,
  isHtmlEditorDocument,
  isMarkdownEditorDocument,
  isRichTextEditorDocument,
  isSettledEditorDocument,
  moduleKeyFromReference,
  normalizeHtmlDocument,
  normalizeMarkdownDocument,
  normalizeRichTextDocument,
  readCmsLinkSettingValue,
  readCmsLinkSettingValues,
  sanitizeHtmlDocument,
  sanitizeMarkdownDocument,
  sanitizeRichTextDocument,
  type CmsAssetType,
} from '@admin/features/cms/form/editor-document';
import { readPriceAmount } from '@admin/features/cms/form/price';
import type { SettingConditionOperator } from '../../contract/setting-condition.ts';
import type { CmsResourceName } from '../../contract/resource-name.ts';
import { cmsAssetKindForValueType, cmsValueTypeShape, isCmsLinkValueType, type CmsLinkValueTypeName, type CmsResourceValueTypeName } from '../../contract/value-resource.ts';
import { cmsValueTypeNames, isCmsValueTypeName, type CmsValueTypeName } from '../../contract/value-type.ts';
import { isCmsTableRow } from '../../contract/table-value.ts';
import { isCmsValueProjection, type CmsJsonValueType, type CmsStringValueType } from '../../contract/translation-projection.ts';
import type { CmsBranchValueType, CmsValueWalk } from '../../contract/value-walk.ts';
import { themeDocumentScopes, type ThemeDocumentScope } from '../../contract/theme-scope.ts';
import { findTemplateSeed, templateRendersLayoutSlots } from '../../contract/manifest.ts';
import { isParagraphSetting, omitStoredParagraphValues } from '../../contract/setting-content.ts';
import { collectThemeSettingTexts } from './setting-text.ts';
import { normalizeThemeViewport } from './viewport.ts';
import { msg } from "@admin/common/i18n";

export type ThemePackageRef = { key: string; name: string; version: string; description?: string };
type SettingCondition = { field: string; operator: SettingConditionOperator; value?: unknown };
export const cmsSettingTypes = [...cmsValueTypeNames, "paragraph"] as const;
export type CmsSettingType = typeof cmsSettingTypes[number];
type SettingMatchesValueTypes = CmsSettingType extends CmsValueTypeName | "paragraph"
  ? CmsValueTypeName extends CmsSettingType ? true : never
  : never;
const settingMatchesValueTypes: SettingMatchesValueTypes = true;
void settingMatchesValueTypes;
export type TableColumnDefinition = string;
export type ValueTypeNode = { type: string; fields?: ValueTypeField[]; items?: ValueTypeNode; columns?: [TableColumnDefinition, ...TableColumnDefinition[]]; columnForm?: string; reference?: string; options?: Array<{ label: string; value: string | number }>; minItems?: number; maxItems?: number; maxDepth?: number; min?: number; max?: number; step?: number; unit?: string; area?: string; locale?: boolean; presentation?: { control?: string; sortable?: boolean; stableId?: boolean } };
export type ValueTypeField = ValueTypeNode & { key: string; label?: string; description?: string; required?: boolean; default?: unknown };
export type SettingField = {
  type: CmsSettingType;
  fieldModules?: readonly string[];
  assetTypes?: readonly CmsAssetType[];
  id: string;
  label: string;
  description?: string;
  locale?: boolean;
  legacyTranslation?: Readonly<{ itemTextKeys?: readonly string[]; textKey?: string; plainText?: boolean }>;
  required?: boolean;
  default: unknown;
  options?: Array<{ label: string; value: string | number }>;
  legacyOptions?: Array<{ label: string; value: string | number }>;
  min?: number;
  max?: number;
  step?: number;
  /** Shown beside a slider. Not stored as part of the number. */
  unit?: string;
  area?: string;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  minItems?: number;
  maxItems?: number;
  maxDepth?: number;
  fields?: SettingField[];
  items?: { type: "object"; fields: SettingField[] };
  /** Stored array entries are this field's value. The form editor wraps each one as `{ value }`. */
  itemValue?: SettingField;
  columns?: [TableColumnDefinition, ...TableColumnDefinition[]];
  columnForm?: string;
  presentation?: { control?: string; sortable?: boolean; stableId?: boolean };
  languages?: string[];
  reference?: string;
  /** Editor-only paragraph copy. Markdown links render in the settings sidebar and are not stored. */
  content?: string;
  valueType?: boolean;
  visibleWhen?: { all?: SettingCondition[]; any?: SettingCondition[] };
};
export const themeSlotScopes = themeDocumentScopes;
export type ThemeSlotScope = ThemeDocumentScope;
export type SlotDefinition = { key: string; label: string; scope: ThemeSlotScope; groups: string[]; min?: number; max?: number; availableWhen?: { minWidth?: number; maxWidth?: number }; defaultSections?: Array<{ id?: string; key: string; settings?: Record<string, unknown>; messages?: Record<string, string> }> };

const themeSlotScopeLabels = {
  layout: "Theme",
  template: "Template",
  page: "Page",
} satisfies Record<ThemeSlotScope, string>;

const themeSlotOwnsGroups = {
  layout: true,
  template: false,
  page: false,
} satisfies Record<ThemeSlotScope, boolean>;

export function knownThemeSlotScope(scope: unknown, fallback: ThemeSlotScope): ThemeSlotScope {
  return typeof scope === "string" && (themeSlotScopes as readonly string[]).includes(scope) ? scope as ThemeSlotScope : fallback;
}

export function themeSlotScopeLabel(scope: ThemeSlotScope) {
  return themeSlotScopeLabels[scope];
}

export function themeSlotDefaultGroups(scope: ThemeSlotScope, key: string) {
  return themeSlotOwnsGroups[scope] ? [key] : ["content"];
}
type SettingBinds = Record<string, string>;
export type LayoutDefinition = { type: "layout"; key: string; label: string; agentDescription?: string; settings: SettingField[]; settingBinds?: SettingBinds; messages: SettingField[]; slots: SlotDefinition[] };
export type TemplateDefinition = { type: "template"; key: string; label: string; agentDescription?: string; layout: boolean; settings: SettingField[]; settingBinds?: SettingBinds; messages: SettingField[]; slots: SlotDefinition[] };
export type TemplateSeed = { key: string; instanceKey: string; label: string; layout?: boolean };
export type SectionDefinition = { type: "section"; key: string; label: string; agentDescription?: string; groups: string[]; settings: SettingField[]; settingBinds?: SettingBinds; messages: SettingField[] };

export function matchesSlotGroups(section: Pick<SectionDefinition, "groups">, slot: Pick<SlotDefinition, "groups">) {
  return section.groups.some((group) => slot.groups.includes(group));
}

export function canPlaceSection(section: Pick<SectionDefinition, "groups">, slot: Pick<SlotDefinition, "groups" | "max">, sectionCount: number) {
  return matchesSlotGroups(section, slot) && (slot.max === undefined || sectionCount < slot.max);
}

export function sectionsAcceptedBySlot<T extends { key: string }>(
  sections: readonly T[],
  slot: Pick<SlotDefinition, "groups" | "max">,
  sectionCount: number,
  definitions: readonly Pick<SectionDefinition, "key" | "groups">[],
) {
  const accepted: T[] = [];
  let count = sectionCount;
  for (const section of sections) {
    const definition = definitions.find((item) => item.key === section.key);
    if (!definition || !canPlaceSection(definition, slot, count)) continue;
    accepted.push(section);
    count += 1;
  }
  return accepted;
}

type ThemeManifest = ReturnType<typeof normalizeThemeManifest>;

let themeManifestRequest: Promise<ThemeManifest> | undefined;
let themeManifestPending = false;
let themeManifestCurrent: ThemeManifest | undefined;
const emptyThemeTexts: readonly string[] = [];
const themeManifestListeners = new Set<() => void>();

function publishThemeManifest() {
  for (const listener of themeManifestListeners) listener();
}

export function subscribeThemeManifest(listener: () => void) {
  themeManifestListeners.add(listener);
  return () => {
    themeManifestListeners.delete(listener);
  };
}

export function themeManifestTexts() {
  return themeManifestCurrent?.texts ?? emptyThemeTexts;
}

function startThemeManifest() {
  themeManifestPending = true;
  const request = readThemeManifest().then(
    (manifest) => {
      if (themeManifestRequest === request) {
        themeManifestPending = false;
        themeManifestCurrent = manifest;
        publishThemeManifest();
      }
      return manifest;
    },
    (error: unknown) => {
      if (themeManifestRequest === request) {
        themeManifestRequest = undefined;
        themeManifestPending = false;
      }
      throw error;
    },
  );
  themeManifestRequest = request;
  return request;
}

export function loadThemeManifest() {
  themeManifestRequest ??= startThemeManifest();
  return themeManifestRequest;
}

export function beginThemeManifest() {
  if (themeManifestPending && themeManifestRequest) return themeManifestRequest;
  return startThemeManifest();
}

export function peekThemeManifest() {
  return themeManifestCurrent;
}

async function readThemeManifest() {
  const { readThemeSettings } = await import("./theme-settings");
  return normalizeThemeManifest(await readThemeSettings<unknown>());
}

export async function loadLayoutDefinition() {
  return (await loadThemeManifest()).layout;
}

export async function loadTemplateDefinition(instanceKey: string) {
  const manifest = await loadThemeManifest();
  const definition = matchTemplateDefinition(manifest.templates, manifest.templateSeeds, instanceKey);
  if (!definition) throw new Error(msg("Template definition is missing"));
  return definition;
}

export async function loadTemplateNavigation(instanceKey: string) {
  const manifest = await loadThemeManifest();
  const template = matchTemplateDefinition(manifest.templates, manifest.templateSeeds, instanceKey);
  if (!template) throw new Error(msg("Template definition is missing"));
  return {
    templateKey: template.key,
    layoutSlots: templateRendersLayoutSlots(instanceKey, manifest.templateSeeds, template.layout) ? manifest.layout.slots : [],
    slots: template.slots,
    sections: manifest.sections,
  };
}

function matchTemplateDefinition(templates: TemplateDefinition[], seeds: readonly TemplateSeed[], instanceKey: string) {
  const seed = findTemplateSeed(instanceKey, seeds);
  if (seed) return templates.find((item) => item.key === seed.key);
  const exact = templates.find((item) => item.key === instanceKey);
  if (exact) return exact;
  return templates
    .filter((item) => instanceKey.startsWith(`${item.key}.`))
    .sort((left, right) => right.key.length - left.key.length)[0];
}

export async function loadPageEditorDefinitions(templateKey?: string) {
  const manifest = await loadThemeManifest();
  const catalogKeys = manifest.templates.map((item) => item.key);
  const directory = templateKey
    ? catalogKeys.includes(templateKey)
      ? templateKey
      : catalogKeys.filter((key) => templateKey.startsWith(`${key}.`)).sort((left, right) => right.length - left.length)[0]
    : undefined;
  const requested = directory ? manifest.templates.find((item) => item.key === directory) : undefined;
  const template = requested ?? manifest.templates.find((item) => item.key === "page");
  if (!template) throw new Error(msg("Theme editor definitions are incomplete"));
  return {
    themePackage: manifest.package,
    themeViewport: manifest.viewport,
    layout: manifest.layout,
    template,
    sections: manifest.sections,
  };
}

function normalizeThemeManifest(data: unknown) {
  const source = manifestSource(data);
  const layout = normalizeLayout(source.layout);
  const layoutSlotKeys = new Set(layout.slots.filter((slot) => slot.scope === "layout").map((slot) => slot.key));
  const templates = asArray(source.templates).map(normalizeTemplate);
  const sections = asArray(source.sections).map((section) => normalizeSection(section, layoutSlotKeys));
  if (!templates.length || !sections.length) throw new Error(msg("Theme editor definitions are incomplete"));
  return {
    package: normalizePackage(source.package, layout.label),
    viewport: normalizeThemeViewport(source.viewport),
    preview: source.preview === true,
    layout,
    templates,
    templateSeeds: asArray(source.templateSeeds).flatMap((item) => {
      const seed = normalizeTemplateSeed(item);
      return seed ? [seed] : [];
    }),
    sections,
    texts: collectThemeSettingTexts(source),
  };
}

function manifestSource(data: unknown) {
  if (!isRecord(data)) throw new Error(msg("Invalid Theme installation response"));
  const nested = data.settings;
  if (isRecord(nested)) return nested;
  if (isRecord(data.layout) && Array.isArray(data.templates) && Array.isArray(data.sections)) return data;
  throw new Error(msg("Invalid Theme installation response"));
}

function normalizeLayout(value: unknown): LayoutDefinition {
  if (!isRecord(value) || !Array.isArray(value.slots)) throw new Error(msg("Theme editor definitions are incomplete"));
  const label = textOr(value.label, msg("Layout"));
  return {
    type: "layout",
    key: textOr(value.key, slug(label)),
    label,
    agentDescription: typeof value.agentDescription === "string" ? value.agentDescription.trim() || undefined : undefined,
    settings: normalizeSettings(value.settings),
    settingBinds: stringRecord(value.settingBinds),
    messages: normalizeMessages(value.messages),
    slots: value.slots.map((slot) => normalizeSlot(slot, "layout")),
  };
}

function normalizeTemplate(value: unknown): TemplateDefinition {
  if (!isRecord(value) || typeof value.key !== "string") throw new Error(msg("Theme editor definitions are incomplete"));
  return {
    type: "template",
    key: value.key,
    label: textOr(value.label, value.key),
    agentDescription: typeof value.agentDescription === "string" ? value.agentDescription.trim() || undefined : undefined,
    layout: value.layout !== false,
    settings: normalizeSettings(value.settings),
    settingBinds: stringRecord(value.settingBinds),
    messages: normalizeMessages(value.messages),
    slots: asArray(value.slots).map((slot) => normalizeSlot(slot, "template")),
  };
}

function normalizeTemplateSeed(value: unknown): TemplateSeed | undefined {
  if (!isRecord(value) || typeof value.key !== "string" || typeof value.instanceKey !== "string") return undefined;
  return {
    key: value.key,
    instanceKey: value.instanceKey,
    label: textOr(value.label, value.instanceKey),
    ...(value.layout === false ? { layout: false } : {}),
  };
}

function normalizeSection(value: unknown, layoutSlotKeys: ReadonlySet<string>): SectionDefinition {
  if (!isRecord(value) || typeof value.key !== "string") throw new Error(msg("Theme editor definitions are incomplete"));
  return {
    type: "section",
    key: value.key,
    label: textOr(value.label, value.key),
    agentDescription: typeof value.agentDescription === "string" ? value.agentDescription.trim() || undefined : undefined,
    groups: stringList(value.groups) ?? (layoutSlotKeys.has(value.key) ? [value.key] : ["content"]),
    settings: normalizeSettings(value.settings),
    settingBinds: stringRecord(value.settingBinds),
    messages: normalizeMessages(value.messages),
  };
}

function normalizeSlot(value: unknown, fallbackScope: SlotDefinition["scope"]): SlotDefinition {
  if (!isRecord(value) || typeof value.key !== "string") throw new Error(msg("Theme editor definitions are incomplete"));
  const scope = knownThemeSlotScope(value.scope, fallbackScope);
  const min = finiteNumber(value.min);
  const max = finiteNumber(value.max);
  const availableWhen = slotAvailableWhen(value.availableWhen);
  return {
    key: value.key,
    label: textOr(value.label, value.key),
    scope,
    groups: stringList(value.groups) ?? themeSlotDefaultGroups(scope, value.key),
    ...(min === undefined ? {} : { min }),
    ...(max === undefined ? {} : { max }),
    ...(availableWhen ? { availableWhen } : {}),
    ...(Array.isArray(value.defaultSections) ? { defaultSections: value.defaultSections as SlotDefinition["defaultSections"] } : {}),
  };
}

const keepParsedDefault = (field: SettingField) => field.default;

const parsedSettingDefaults = {
  text: keepParsedDefault,
  textarea: keepParsedDefault,
  markdown: keepParsedDefault,
  html: keepParsedDefault,
  rich: keepParsedDefault,
  code: keepParsedDefault,
  number: keepParsedDefault,
  slider: keepParsedDefault,
  point: keepParsedDefault,
  points: keepParsedDefault,
  switch: keepParsedDefault,
  select: keepParsedDefault,
  color: keepParsedDefault,
  date: keepParsedDefault,
  time: keepParsedDefault,
  datetime: keepParsedDefault,
  object: keepParsedDefault,
  array: keepParsedDefault,
  tree: keepParsedDefault,
  table: keepParsedDefault,
  json: keepParsedDefault,
  price: keepParsedDefault,
  file: keepParsedDefault,
  image: keepParsedDefault,
  audio: keepParsedDefault,
  video: keepParsedDefault,
  files: keepParsedDefault,
  images: keepParsedDefault,
  audios: keepParsedDefault,
  videos: keepParsedDefault,
  link: keepParsedDefault,
  links: keepParsedDefault,
  module: keepParsedDefault,
  modules: keepParsedDefault,
  paragraph: keepParsedDefault,
} satisfies Record<CmsSettingType, (field: SettingField) => unknown>;

function normalizeSettings(value: unknown): SettingField[] {
  return asArray(value).flatMap((field, index) => {
    if (!isRecord(field) || typeof field.type !== "string") return [];
    if (field.type === "paragraph") {
      if (typeof field.content !== "string" || !field.content.trim()) return [];
      return [{ type: "paragraph", id: `__paragraph_${index}`, label: "", content: field.content, default: null }];
    }
    if (typeof field.id !== "string" || typeof field.label !== "string") return [];
    const next = normalizeFieldExpressionSetting({ ...field, default: "default" in field ? field.default : null }) as SettingField;
    const parseDefault = parsedSettingDefaults[next.type];
    if (parseDefault) next.default = parseDefault(next);
    return [next];
  });
}

function normalizeFieldExpressionSetting(value: unknown): unknown {
  if (!isRecord(value)) return value;
  if (value.type === "field" || value.type === "fields") {
    const { module, ...field } = value;
    const candidates: unknown[] = Array.isArray(module) ? module : [module];
    const fieldModules = [...new Set(candidates.filter((key): key is string => typeof key === "string" && key.length > 0))];
    return { ...field, type: "text", fieldModules, locale: false, default: typeof field.default === "string" ? field.default : "" };
  }
  if (Array.isArray(value.fields)) return { ...value, fields: value.fields.map(normalizeFieldExpressionSetting) };
  if (isRecord(value.items)) return { ...value, items: normalizeFieldExpressionSetting(value.items) };
  return value;
}

function normalizePackage(value: unknown, layoutLabel: string): ThemePackageRef {
  if (isRecord(value) && typeof value.key === "string" && typeof value.name === "string" && typeof value.version === "string") {
    return {
      key: value.key,
      name: value.name,
      version: value.version,
      ...(typeof value.description === "string" ? { description: value.description } : {}),
    };
  }
  const name = layoutLabel || "Theme";
  return { key: slug(name), name, version: "1" };
}

function finiteNumber(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function slotAvailableWhen(value: unknown) {
  if (!isRecord(value)) return undefined;
  const minWidth = finiteNumber(value.minWidth);
  const maxWidth = finiteNumber(value.maxWidth);
  if (minWidth === undefined && maxWidth === undefined) return undefined;
  return {
    ...(minWidth === undefined ? {} : { minWidth }),
    ...(maxWidth === undefined ? {} : { maxWidth }),
  };
}

const reservedMessageId = /^__paragraph_\d+$/;

function normalizeMessages(value: unknown): SettingField[] {
  const seen = new Set<string>();
  return asArray(value).flatMap((item, index): SettingField[] => {
    if (!isRecord(item) || typeof item.type !== "string") return [];
    if (item.type === "paragraph") {
      if (typeof item.content !== "string" || !item.content.trim()) return [];
      return [{ type: "paragraph", id: `__paragraph_${index}`, label: "", content: item.content, default: null }];
    }
    if (item.type !== "message" || typeof item.id !== "string" || !item.id || seen.has(item.id) || reservedMessageId.test(item.id)) return [];
    seen.add(item.id);
    const label = typeof item.label === "string" && item.label.trim() ? item.label : item.id;
    const description = typeof item.description === "string" && item.description.trim() ? item.description : undefined;
    return [{
      type: "textarea",
      id: item.id,
      label,
      ...(description ? { description } : {}),
      default: typeof item.default === "string" ? item.default : "",
    }];
  });
}

/** Stored message map. Paragraphs stay in the editor definition. */
export function messageRecord(fields: readonly SettingField[]): Record<string, string> {
  const messages: Record<string, string> = {};
  for (const field of fields) {
    if (isParagraphSetting(field)) continue;
    messages[field.id] = typeof field.default === "string" ? field.default : "";
  }
  return messages;
}

function stringRecord(value: unknown) {
  if (!isRecord(value)) return {};
  return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
}

function stringList(value: unknown) {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) return undefined;
  return value.length ? value as string[] : undefined;
}

function asArray(value: unknown) {
  return Array.isArray(value) ? value : [];
}

function textOr(value: unknown, fallback: string) {
  return typeof value === "string" && value.trim() ? value : fallback;
}

function slug(value: string) {
  const normalized = value.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return normalized || "theme";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function readDefaults(fields: SettingField[]) {
  return Object.fromEntries(storedSettings(fields).map((field) => [field.id, indexStoredListIds(field, structuredClone(field.default))]));
}

const keepIndexedValue = (_field: SettingField, value: unknown) => value;

const storedListByWalk = {
  none: keepIndexedValue,
  object: (field: SettingField, value: unknown) => {
    const record = asRecord(value);
    if (!record) return value;
    const next = { ...record };
    for (const child of storedSettings(field.fields)) {
      if (!(child.id in next)) continue;
      next[child.id] = indexStoredListIds(child, next[child.id]);
    }
    return next;
  },
  array: (field: SettingField, value: unknown) => {
    if (!Array.isArray(value)) return value;
    const next = value.map((item) => indexStoredArrayItem(field, item));
    return everyRecord(next) ? assignFormArrayItemIds(next) : next;
  },
  tree: (field: SettingField, value: unknown) => Array.isArray(value) ? normalizeTreeSettingNodes(field, value) : value,
} satisfies Record<CmsValueWalk, (field: SettingField, value: unknown) => unknown>;

function indexStoredListIds(field: SettingField, value: unknown): unknown {
  if (field.type === "point" || field.type === "points") return normalizeSettingValue(field, value);
  const walk: CmsValueWalk = isCmsValueTypeName(field.type) ? cmsValueTypeShape(field.type).walk : "none";
  return storedListByWalk[walk](field, value);
}

function indexStoredArrayItem(field: SettingField, item: unknown) {
  const record = asRecord(item);
  if (!record) return item;
  const next = { ...record };
  for (const child of storedSettings(field.items?.fields)) {
    if (child.id === "id" || !(child.id in next)) continue;
    next[child.id] = indexStoredListIds(child, next[child.id]);
  }
  return next;
}

function everyRecord(items: readonly unknown[]): items is Record<string, unknown>[] {
  return items.every((item) => asRecord(item) !== undefined);
}

export function areSettingValuesEqual(left: Record<string, unknown>, right: Record<string, unknown>) {
  return JSON.stringify(left) === JSON.stringify(right);
}

export function toFormValues(fields: SettingField[], values: Record<string, unknown>) {
  const formValues: Record<string, unknown> = {};
  for (const field of storedSettings(fields)) {
    setFormValue(formValues, field.id, normalizeInitialSetting(field, values));
  }
  return formValues;
}

function normalizeInitialSetting(field: SettingField, values: Record<string, unknown>) {
  const value = values[field.id];
  return normalizeSettingValue(field, value === undefined ? field.default : value);
}

export function sanitizeStoredSettingValues(
  fields: readonly SettingField[],
  values: Record<string, unknown>,
): Record<string, unknown> {
  const next = { ...values };
  for (const field of fields) {
    if (isParagraphSetting(field)) {
      delete next[field.id];
      continue;
    }
    if (!(field.id in next)) continue;
    next[field.id] = sanitizeStoredSettingValue(field, next[field.id]);
  }
  return omitStoredParagraphValues(next) as Record<string, unknown>;
}

function keepSettingValue(field: SettingField, value: unknown) {
  return field ? value : value;
}

function normalizeAssetSetting(type: CmsValueTypeName) {
  const kind = cmsAssetKindForValueType(type);
  return (field: SettingField, value: unknown) => {
    if (type === "files" && field.assetTypes?.length) return value ?? [];
    return cmsValueTypeShape(type).many
      ? normalizeAssetReferences(value, kind)
      : normalizeAssetReference(value, kind);
  };
}

type SettingNormalizer = (field: SettingField, value: unknown) => unknown;
type CommitScalarType = Exclude<CmsSettingType, CmsResourceValueTypeName | CmsStringValueType>;
type SettingScalarType = Exclude<CommitScalarType, CmsBranchValueType | CmsJsonValueType | CmsLinkValueTypeName>;

const htmlDocumentCommits = new WeakMap<object, unknown>();
const markdownDocumentCommits = new WeakMap<object, unknown>();
const richDocumentCommits = new WeakMap<object, unknown>();

function commitParsedDocument(cache: WeakMap<object, unknown>, value: unknown, produce: (value: unknown) => unknown) {
  if (value !== null && typeof value === "object") {
    if (cache.has(value)) return cache.get(value);
    const next = produce(value);
    cache.set(value, next);
    return next;
  }
  return produce(value);
}

function commitHtmlDocument(value: unknown) {
  if (isSettledEditorDocument(value)) return value;
  return commitParsedDocument(htmlDocumentCommits, value, (document) => sanitizeHtmlDocument(normalizeHtmlDocument(document)));
}

function commitMarkdownDocument(value: unknown) {
  if (isSettledEditorDocument(value)) return value;
  return commitParsedDocument(markdownDocumentCommits, value, (document) => sanitizeMarkdownDocument(normalizeMarkdownDocument(document)));
}

function commitRichDocument(value: unknown) {
  if (isSettledEditorDocument(value)) return value;
  return commitParsedDocument(richDocumentCommits, value, (document) => sanitizeRichTextDocument(normalizeRichTextDocument(document)));
}

const walkSettingNormalizers = {
  object: (field, value) => normalizeObjectSetting(field, value),
  tree: (field, value) => normalizeTreeSettingNodes(field, value),
  array: (field, value) => normalizeArraySetting(field, value),
} satisfies Record<CmsBranchValueType, SettingNormalizer>;

const scalarSettingNormalizers = {
  number: keepSettingValue,
  slider: keepSettingValue,
  point: (_field, value) => normalizePointValue(value),
  points: (_field, value) => normalizePointsValue(value),
  switch: keepSettingValue,
  select: keepSettingValue,
  color: keepSettingValue,
  date: keepSettingValue,
  time: keepSettingValue,
  datetime: keepSettingValue,
  paragraph: keepSettingValue,
  html: (_field, value) => commitHtmlDocument(value),
  markdown: (_field, value) => commitMarkdownDocument(value),
  rich: (_field, value) => commitRichDocument(value),
  code: (field, value) => {
    const record = asRecord(value);
    return record && typeof record.language === "string" && typeof record.content === "string"
      ? { language: record.language, content: record.content }
      : structuredClone(field.default);
  },
  price: (field, value) => normalizeStoredPrice(value) ?? structuredClone(field.default),
} satisfies Record<SettingScalarType, SettingNormalizer>;

const resourceSettingNormalizers = {
  asset: normalizeAssetSetting,
  module: (type) => (field, value) => cmsValueTypeShape(type).many
    ? normalizeModuleReferences(value, field.reference)
    : normalizeModuleReference(value, field.reference),
} satisfies Record<CmsResourceName, (type: CmsResourceValueTypeName) => SettingNormalizer>;

const settingNormalizers = {} as Record<CmsSettingType, SettingNormalizer>;
for (const type of cmsSettingTypes) {
  const shape = type === "paragraph" ? undefined : cmsValueTypeShape(type);
  const walk = shape?.walk;
  if (walk && walk !== "none") settingNormalizers[type] = walkSettingNormalizers[walk];
  else if (isCmsLinkValueType(type)) settingNormalizers[type] = cmsValueTypeShape(type).many ? normalizeLinksSetting : normalizeLinkSetting;
  else if (isCmsValueProjection(type, "string") || isCmsValueProjection(type, "json")) settingNormalizers[type] = keepSettingValue;
  else if (shape?.resource) settingNormalizers[type] = resourceSettingNormalizers[shape.resource](type as CmsResourceValueTypeName);
  else settingNormalizers[type] = scalarSettingNormalizers[type as SettingScalarType];
}

export function normalizeSettingValue(field: SettingField, value: unknown): unknown {
  const normalizer = settingNormalizers[field.type];
  return normalizer ? normalizer(field, value) : value;
}

function commitFormValue(field: SettingField, value: unknown) {
  return field ? value : value;
}

function commitNormalized(field: SettingField, value: unknown, previous: unknown) {
  if (field.type === "object" || field.type === "array" || field.type === "tree") return commitStoredSetting(field, value, previous);
  if (field.type === "table") return commitTableSetting(value, previous);
  return normalizeSettingValue(field, value);
}

function commitTableSetting(value: unknown, previous: unknown) {
  if (!isTableRows(value)) return value;
  const prior = isTableRows(previous) ? previous : undefined;
  if (!prior || prior.length !== value.length) return value.map((row) => [...row]);
  let next: string[][] | undefined;
  for (let index = 0; index < value.length; index += 1) {
    const row = value[index]!;
    const old = prior[index];
    const kept = old && old !== row && sameTableCells(old, row) ? old : undefined;
    if (!next) {
      if (kept) continue;
      next = prior.slice(0, index);
    }
    next.push(kept ?? [...row]);
  }
  return next ?? previous;
}

function isTableRows(value: unknown): value is string[][] {
  return Array.isArray(value) && value.every((row) => isCmsTableRow(row));
}

function sameTableCells(left: readonly string[], right: readonly string[]) {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

function commitStoredSetting(field: SettingField, value: unknown, previous: unknown): unknown {
  if (value === previous) return previous;
  if (field.type === "object") return commitObjectSetting(field, value, previous);
  if (field.type === "array") return commitArraySetting(field, value, previous);
  if (field.type === "tree") return commitTreeSetting(field, value, previous);
  return normalizeSettingValue(field, value);
}

function commitObjectSetting(field: SettingField, value: unknown, previous: unknown) {
  const record = asRecord(value);
  const prior = asRecord(previous);
  const fields = storedSettings(field.fields);
  if (!record || !prior || hasUnknownStoredKeys(prior, fields)) return normalizeObjectSetting(field, value);
  return commitObjectFields(fields, record, prior);
}

function commitArraySetting(field: SettingField, value: unknown, previous: unknown) {
  const items = Array.isArray(value) ? value : undefined;
  const priorItems = Array.isArray(previous) ? previous : undefined;
  const fields = itemFieldsWithoutId(field.items?.fields);
  if (!items || !priorItems || items.length !== priorItems.length || !field.items?.fields) return normalizeArraySetting(field, value);
  return commitSameLengthList(items, priorItems, (item, prior) => {
    if (!asRecord(item) || !asRecord(prior)) return invalidListItem;
    return commitArrayItem(field, fields, item, prior);
  }, () => normalizeArraySetting(field, value));
}

function commitArrayItem(field: SettingField, fields: readonly SettingField[], item: unknown, previous: unknown) {
  const record = asRecord(item);
  const prior = asRecord(previous);
  if (!record || !prior || hasUnknownStoredKeys(prior, fields, storedIdKey)) return normalizeArrayItem(field, record ?? {});
  const committed = commitObjectFields(fields, record, prior);
  if (committed === prior) return prior;
  const next = asRecord(committed);
  if (!next) return committed;
  const id = typeof record.id === "string" ? record.id : prior.id;
  return typeof id === "string" && next.id !== id ? { ...next, id } : next;
}

function commitTreeSetting(field: SettingField, value: unknown, previous: unknown) {
  if (!Array.isArray(value) || !Array.isArray(previous)) return normalizeTreeSettingNodes(field, value);
  const nodes = commitTreeLevel(field, value, previous);
  return nodes === previous ? previous : nodes;
}

function commitTreeLevel(field: SettingField, nodes: readonly unknown[], previous: readonly unknown[]): unknown {
  if (nodes.length !== previous.length) return normalizeTreeSettingNodes(field, nodes);
  const fields = storedSettings(field.fields);
  return commitSameLengthList(nodes, previous, (node, prior) => commitTreeNode(field, fields, node, prior));
}

const invalidListItem = {};

function commitSameLengthList(
  items: readonly unknown[],
  previous: readonly unknown[],
  commit: (item: unknown, prior: unknown) => unknown,
  invalid?: () => unknown,
) {
  let next: unknown[] | undefined;
  let renumber = false;
  for (let index = 0; index < items.length; index += 1) {
    const prior = previous[index];
    const committed = commit(items[index], prior);
    if (committed === invalidListItem && invalid) return invalid();
    if (storedId(committed) !== String(index + 1)) renumber = true;
    if (!next) {
      if (committed === prior) continue;
      next = previous.slice(0, index);
    }
    next.push(committed);
  }
  if (!next) return renumber ? numberStoredIds(previous) : previous;
  return renumber ? numberStoredIds(next) : next;
}

function commitTreeNode(field: SettingField, fields: readonly SettingField[], node: unknown, previous: unknown) {
  const record = asRecord(node);
  const prior = asRecord(previous);
  if (!record || !prior || hasUnknownStoredKeys(prior, fields, storedTreeKeys)) {
    const normalized = normalizeTreeSettingNodes(field, [node]);
    return normalized[0] ?? node;
  }
  const body = commitObjectFields(fields, record, prior);
  const priorChildren = Array.isArray(prior.children) ? prior.children : [];
  const currentChildren = Array.isArray(record.children) ? record.children : [];
  const children = commitTreeLevel(field, currentChildren, priorChildren);
  if (body === prior && (children === prior.children || (currentChildren.length === 0 && priorChildren.length === 0))) return prior;
  const base = body === prior ? prior : asRecord(body) ?? {};
  return children === prior.children ? { ...base, children: prior.children } : { ...base, children };
}

function commitObjectFields(fields: readonly SettingField[], record: Record<string, unknown>, previous: Record<string, unknown>) {
  let next: Record<string, unknown> | undefined;
  for (let index = 0; index < fields.length; index += 1) {
    const child = fields[index]!;
    const current = child.id in record ? record[child.id] : child.default;
    const before = previous[child.id];
    const committed = current === before ? before : commitStoredSetting(child, current, before);
    if (!next) {
      if (committed === before) continue;
      next = {};
      for (let earlier = 0; earlier < index; earlier += 1) {
        const earlierField = fields[earlier]!;
        next[earlierField.id] = previous[earlierField.id];
      }
    }
    next[child.id] = committed;
  }
  return next ?? previous;
}

const storedIdKey = ["id"];
const storedTreeKeys = ["id", "children"];
const noStoredKeyExtras: readonly string[] = [];
const itemFieldsBySource = new WeakMap<object, readonly SettingField[]>();
const unknownKeyResults = new WeakMap<object, { fields: readonly SettingField[]; extras: readonly string[]; unknown: boolean }>();

function itemFieldsWithoutId(fields: readonly SettingField[] | undefined) {
  const stored = storedSettings(fields);
  if (!fields) return stored;
  const cached = itemFieldsBySource.get(stored);
  if (cached) return cached;
  let hasId = false;
  for (const field of stored) {
    if (field.id !== "id") continue;
    hasId = true;
    break;
  }
  const items = hasId ? stored.filter((child) => child.id !== "id") : stored;
  itemFieldsBySource.set(stored, items);
  return items;
}

function hasUnknownStoredKeys(record: Record<string, unknown>, fields: readonly SettingField[], extras: readonly string[] = noStoredKeyExtras) {
  const cached = unknownKeyResults.get(record);
  if (cached && cached.fields === fields && cached.extras === extras) return cached.unknown;
  const allowed = new Set<string>(extras);
  for (const field of fields) allowed.add(field.id);
  let unknown = false;
  for (const key in record) {
    if (Object.hasOwn(record, key) && !allowed.has(key)) {
      unknown = true;
      break;
    }
  }
  unknownKeyResults.set(record, { fields, extras, unknown });
  return unknown;
}

function storedId(value: unknown) {
  const record = asRecord(value);
  return record && typeof record.id === "string" ? record.id : undefined;
}

function numberStoredIds(items: readonly unknown[]) {
  let changed = false;
  const next = items.map((item, index) => {
    const record = asRecord(item);
    if (!record) return item;
    const id = String(index + 1);
    if (record.id === id) return record;
    changed = true;
    return { ...record, id };
  });
  return changed ? next : items;
}

function normalizeObjectSetting(field: SettingField, value: unknown) {
  const record = asRecord(value) ?? {};
  return Object.fromEntries(storedSettings(field.fields).map((child) => [child.id, normalizeInitialSetting(child, record)]));
}

function normalizeArraySetting(field: SettingField, value: unknown) {
  const items = Array.isArray(value) ? value : [];
  const records = items.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object" && !Array.isArray(item));
  return assignFormArrayItemIds(records.map((item) => normalizeArrayItem(field, item)));
}

function normalizeArrayItem(field: SettingField, item: Record<string, unknown>) {
  return {
    ...Object.fromEntries(itemFieldsWithoutId(field.items?.fields).map((child) => [child.id, normalizeInitialSetting(child, item)])),
    ...(typeof item.id === "string" ? { id: item.id } : {}),
  };
}

type Commit = (field: SettingField, value: unknown, previous: unknown) => unknown;
const scalarFormCommits = {
  number: commitFormValue,
  slider: commitFormValue,
  point: normalizeSettingValue,
  points: normalizeSettingValue,
  switch: commitFormValue,
  select: commitFormValue,
  color: commitFormValue,
  date: commitFormValue,
  time: commitFormValue,
  datetime: commitFormValue,
  json: commitFormValue,
  paragraph: commitFormValue,
  html: (_field, value, previous) => isHtmlEditorDocument(value) ? commitHtmlDocument(value) : previous,
  markdown: (_field, value, previous) => isMarkdownEditorDocument(value) ? commitMarkdownDocument(value) : previous,
  rich: (_field, value, previous) => isRichTextEditorDocument(value) ? commitRichDocument(value) : previous,
  code: (field, value, previous) => {
    const valid = !!value && typeof value === "object" && !Array.isArray(value)
      && typeof (value as { language?: unknown }).language === "string"
      && typeof (value as { content?: unknown }).content === "string";
    return valid ? normalizeSettingValue(field, value) : previous;
  },
  price: commitNormalized,
  object: commitNormalized,
  array: commitNormalized,
  tree: commitNormalized,
  table: commitNormalized,
  link: commitNormalized,
  links: commitNormalized,
} satisfies Record<CommitScalarType, Commit>;
const formCommits = {} as Record<CmsSettingType, Commit>;
for (const type of cmsSettingTypes) {
  formCommits[type] = type !== "paragraph" && cmsValueTypeShape(type).resource ? commitNormalized : isCmsValueProjection(type, "string") ? commitFormValue : scalarFormCommits[type as CommitScalarType];
}

export function matchesSettingChange(fieldId: string, changedName: string) {
  return changedName === fieldId || changedName.startsWith(`${fieldId}.`) || fieldId.startsWith(`${changedName}.`);
}

const exactSettingRecords = new WeakSet<object>();

export function isExactSettingRecord(value: object) {
  return exactSettingRecords.has(value);
}

export function fromFormValues(
  fields: SettingField[],
  values: Record<string, unknown>,
  previous: Record<string, unknown>,
  changedName?: string,
  preserveUndeclared = false,
) {
  const stored = storedSettings(fields);
  if (changedName && exactSettingRecords.has(previous)) {
    const field = onlyChangedField(stored, changedName);
    if (field) {
      const nextValue = committedSetting(field, values, previous);
      if (nextValue === previous[field.id]) return previous;
      const next = { ...previous, [field.id]: nextValue };
      exactSettingRecords.add(next);
      return next;
    }
  }
  const matched = changedName ? stored.filter((field) => matchesSettingChange(field.id, changedName)) : stored;
  const limit = changedName && matched.length > 0 ? new Set(matched.map((field) => field.id)) : undefined;
  const next: Record<string, unknown> = preserveUndeclared ? { ...previous } : {};
  for (const field of stored) {
    if (limit && !limit.has(field.id)) {
      next[field.id] = previous[field.id];
      continue;
    }
    next[field.id] = committedSetting(field, values, previous);
  }
  exactSettingRecords.add(next);
  return next;
}

function committedSetting(field: SettingField, values: Record<string, unknown>, previous: Record<string, unknown>) {
  const value = getFormValue(values, field.id);
  const commit = formCommits[field.type];
  return commit ? commit(field, value, previous[field.id]) : value;
}

function onlyChangedField(stored: readonly SettingField[], changedName: string) {
  let found: SettingField | undefined;
  for (const field of stored) {
    if (!matchesSettingChange(field.id, changedName)) continue;
    if (found) return undefined;
    found = field;
  }
  return found;
}

function sanitizeObjectSetting(field: SettingField, value: unknown) {
  const record = asRecord(value);
  if (!record) return value;
  const next = { ...record };
  for (const child of field.fields ?? []) {
    if (isParagraphSetting(child)) {
      delete next[child.id];
      continue;
    }
    if (!(child.id in next)) continue;
    next[child.id] = sanitizeStoredSettingValue(child, next[child.id]);
  }
  return next;
}

function sanitizeArraySetting(field: SettingField, value: unknown) {
  if (!Array.isArray(value) || !field.items) return value;
  const sanitized = value.map((item) => {
    const record = asRecord(item);
    if (!record) return item;
    const next = { ...record };
    for (const child of field.items!.fields) {
      if (isParagraphSetting(child)) {
        delete next[child.id];
        continue;
      }
      if (child.id === "id" || !(child.id in next)) continue;
      next[child.id] = sanitizeStoredSettingValue(child, next[child.id]);
    }
    return next;
  });
  return everyRecord(sanitized) ? assignFormArrayItemIds(sanitized) : sanitized;
}

type Sanitize = (field: SettingField, value: unknown) => unknown;
const walkSettingSanitizers = {
  object: sanitizeObjectSetting,
  tree: (field, value) => Array.isArray(value) ? normalizeTreeSettingNodes(field, value) : value,
  array: sanitizeArraySetting,
} satisfies Record<CmsBranchValueType, Sanitize>;
const scalarSettingSanitizers = {
  number: commitFormValue,
  slider: commitFormValue,
  point: normalizeSettingValue,
  points: normalizeSettingValue,
  switch: commitFormValue,
  select: commitFormValue,
  color: commitFormValue,
  date: commitFormValue,
  time: commitFormValue,
  datetime: commitFormValue,
  paragraph: commitFormValue,
  code: commitFormValue,
  price: commitFormValue,
  html: (_field, value) => isSettledEditorDocument(value)
    ? value
    : isHtmlEditorDocument(value)
      ? sanitizeHtmlDocument(normalizeHtmlDocument(value))
      : emptyHtmlDocument(),
  markdown: (_field, value) => isSettledEditorDocument(value)
    ? value
    : isMarkdownEditorDocument(value)
      ? sanitizeMarkdownDocument(normalizeMarkdownDocument(value))
      : emptyMarkdownDocument(),
  rich: (_field, value) => isSettledEditorDocument(value)
    ? value
    : isRichTextEditorDocument(value)
      ? sanitizeRichTextDocument(normalizeRichTextDocument(value))
      : emptyRichTextDocument(),
} satisfies Record<SettingScalarType, Sanitize>;
const settingSanitizers = {} as Record<CmsSettingType, Sanitize>;
for (const type of cmsSettingTypes) {
  const shape = type === "paragraph" ? undefined : cmsValueTypeShape(type);
  const walk = shape?.walk;
  if (walk && walk !== "none") settingSanitizers[type] = walkSettingSanitizers[walk];
  else if (isCmsValueProjection(type, "string") || isCmsValueProjection(type, "json") || isCmsLinkValueType(type) || shape?.resource) settingSanitizers[type] = commitFormValue;
  else settingSanitizers[type] = scalarSettingSanitizers[type as SettingScalarType];
}

function sanitizeStoredSettingValue(field: SettingField, value: unknown): unknown {
  const sanitize = settingSanitizers[field.type];
  return sanitize ? sanitize(field, value) : value;
}

/** Persist a 2-decimal amount. Currency is not stored. */
function normalizeStoredPrice(value: unknown) {
  return readPriceAmount(value) ?? null;
}

function normalizeAssetReference(value: unknown, assetType: CmsAssetType) {
  const record = asRecord(value);
  const expected = formatAssetReference(assetType);
  if (!record || typeof record.id !== "string" || !record.id) return null;
  if (record.reference !== expected) return null;
  return { reference: expected, id: record.id };
}

function normalizeAssetReferences(value: unknown, assetType: CmsAssetType) {
  if (!Array.isArray(value)) return [];
  const ids = new Set<string>();
  return value.flatMap((item) => {
    const reference = normalizeAssetReference(item, assetType);
    if (!reference || ids.has(reference.id)) return [];
    ids.add(reference.id);
    return [reference];
  });
}

function normalizeModuleReference(value: unknown, expectedModuleKey?: string) {
  const record = asRecord(value);
  if (!record || typeof record.id !== "string" || !record.id) return null;
  if (typeof record.reference !== "string" || !record.reference) return null;
  const moduleKey = moduleKeyFromReference(record.reference);
  if (!moduleKey) return null;
  if (expectedModuleKey && moduleKey !== expectedModuleKey) return null;
  return { id: record.id, reference: formatModuleReference(moduleKey) };
}

function normalizeModuleReferences(value: unknown, expectedModuleKey?: string) {
  if (!Array.isArray(value)) return [];
  const ids = new Set<string>();
  return value.flatMap((item) => {
    const reference = normalizeModuleReference(item, expectedModuleKey);
    if (!reference || ids.has(reference.id)) return [];
    ids.add(reference.id);
    return [reference];
  });
}

function normalizeLinkSetting(_field: SettingField, value: unknown) {
  return readCmsLinkSettingValue(value);
}

function normalizeLinksSetting(_field: SettingField, value: unknown) {
  return Array.isArray(value) ? readCmsLinkSettingValues(value) : [];
}

function normalizeTreeSettingNodes(field: SettingField, value: unknown): unknown[] {
  const nodes = Array.isArray(value) ? value : [];
  return numberFormTreeNodes(nodes.flatMap((item) => {
    const record = asRecord(item);
    if (!record) return [];
    return [{
      ...Object.fromEntries(storedSettings(field.fields).map((child) => [child.id, normalizeInitialSetting(child, record)])),
      children: normalizeTreeSettingNodes(field, record.children),
    }];
  }));
}

const storedSettingLists = new WeakMap<object, readonly SettingField[]>();
const noStoredSettings: readonly SettingField[] = [];

function storedSettings(fields: readonly SettingField[] | undefined) {
  if (!fields) return noStoredSettings;
  const cached = storedSettingLists.get(fields);
  if (cached) return cached;
  for (const field of fields) {
    if (!isParagraphSetting(field)) continue;
    const stored = fields.filter((item) => !isParagraphSetting(item));
    storedSettingLists.set(fields, stored);
    return stored;
  }
  storedSettingLists.set(fields, fields);
  return fields;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function getFormValue(values: Record<string, unknown>, path: string): unknown {
  if (!path.includes(".")) return values[path];
  return path.split(".").reduce<unknown>((current, key) => {
    if (!current || typeof current !== "object" || Array.isArray(current)) return undefined;
    return (current as Record<string, unknown>)[key];
  }, values);
}

function setFormValue(values: Record<string, unknown>, path: string, value: unknown) {
  const keys = path.split(".");
  const lastKey = keys.pop();
  if (!lastKey) return;
  let current = values;
  for (const key of keys) {
    const child = current[key];
    if (!child || typeof child !== "object" || Array.isArray(child)) current[key] = {};
    current = current[key] as Record<string, unknown>;
  }
  current[lastKey] = value;
}
