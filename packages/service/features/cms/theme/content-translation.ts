import type { ThemeDocumentScope } from "@service/features/cms/contract/theme-scope.ts";
import { cmsValueTypeTranslation, isCmsValueProjection, type CmsTranslationProjection } from "@service/features/cms/contract/translation-projection.ts";
import { isCmsValueTypeName } from "@service/features/cms/contract/value-type.ts";
import type { JsonValue } from "@platform/schema/index.ts";

export type ThemeTranslationField = Readonly<{
  type: string;
  id: string;
  locale?: boolean;
  legacyTranslation?: Readonly<{ itemTextKeys?: readonly string[]; textKey?: string; plainText?: boolean }>;
  fields?: readonly ThemeTranslationField[];
  items?: Readonly<{
    type: string;
    locale?: boolean;
    fields?: readonly ThemeTranslationField[];
  }>;
}>;

export type ThemeSlotScope = ThemeDocumentScope;

export type ThemeTranslationSlot = Readonly<{
  key: string;
  scope: ThemeSlotScope;
}>;

export type ThemeTranslationComponent = Readonly<{
  settings: readonly ThemeTranslationField[];
  messages: Readonly<Record<string, string>>;
  slots?: readonly ThemeTranslationSlot[];
}>;

export type ThemeTranslationCatalog = Readonly<{
  layout: ThemeTranslationComponent;
  templates: readonly (ThemeTranslationComponent & Readonly<{ key: string }>)[];
  sections: readonly (ThemeTranslationComponent & Readonly<{ key: string }>)[];
}>;

export type ThemeContentScope =
  | Readonly<{ kind: "layout" }>
  | Readonly<{ kind: "template"; templateKey: string }>
  | Readonly<{ kind: "page" }>;

type ThemeContentScopeCover = [ThemeContentScope["kind"]] extends [ThemeDocumentScope]
  ? [ThemeDocumentScope] extends [ThemeContentScope["kind"]] ? true : never
  : never;
const themeContentScopeCover: ThemeContentScopeCover = true;
void themeContentScopeCover;

export function themeTranslationCatalog(value: unknown): ThemeTranslationCatalog {
  const record = asRecord(value);
  return {
    layout: component(record?.layout),
    templates: arrays(record?.templates).flatMap(templateComponent),
    sections: arrays(record?.sections).flatMap(sectionComponent),
  };
}

export function themeSectionIndex(catalog: ThemeTranslationCatalog) {
  return new Map(catalog.sections.map((section) => [section.key, section]));
}

export function matchThemeTemplate(catalog: ThemeTranslationCatalog, templateKey: string) {
  const exact = catalog.templates.find((item) => item.key === templateKey);
  if (exact) return exact;
  return catalog.templates
    .filter((item) => templateKey.startsWith(`${item.key}.`))
    .sort((left, right) => right.key.length - left.key.length)[0];
}

export function projectThemeContent(
  content: JsonValue,
  owner: ThemeTranslationComponent | undefined,
  sections: ReadonlyMap<string, ThemeTranslationComponent>,
  slotsAllowed?: (slot: string) => boolean,
): JsonValue {
  if (!isRecord(content)) return {};
  const result: Record<string, JsonValue> = {};
  const settings = owner ? projectFields(owner.settings, content.settings) : undefined;
  const messages = projectMessages(content.messages, owner?.messages);
  const slots = projectSlots(content.slots, sections, slotsAllowed);
  if (settings) result.settings = settings;
  if (messages) result.messages = messages;
  if (slots) result.slots = slots;
  return result;
}

export function projectThemeScope(
  content: JsonValue,
  catalog: ThemeTranslationCatalog,
  scope: ThemeContentScope,
): JsonValue {
  const sections = themeSectionIndex(catalog);
  const owner = themeScopeOwners[scope.kind](catalog, scope);
  return projectThemeContent(content, owner, sections, themeSlotAllowances[scope.kind](catalog, owner));
}

const themeScopeOwners = {
  layout: (catalog: ThemeTranslationCatalog) => catalog.layout,
  template: (catalog: ThemeTranslationCatalog, scope: ThemeContentScope) => matchThemeTemplate(catalog, scope.kind === "template" ? scope.templateKey : ""),
  page: () => undefined,
} satisfies Record<ThemeContentScope["kind"], (catalog: ThemeTranslationCatalog, scope: ThemeContentScope) => ThemeTranslationComponent | undefined>;

const themeSlotAllowances = {
  layout(catalog: ThemeTranslationCatalog) {
    const slots = declaredSlots(catalog.layout.slots);
    if (!slots.length) return undefined;
    const keys = new Set(slots.filter((slot) => slot.scope === "layout").map((slot) => slot.key));
    return (slot: string) => keys.has(slot);
  },
  template(catalog: ThemeTranslationCatalog, owner: ThemeTranslationComponent | undefined) {
    void catalog;
    const slots = declaredSlots(owner?.slots);
    if (!slots.length) return undefined;
    const keys = new Set(slots.filter((slot) => slot.scope === "template").map((slot) => slot.key));
    return (slot: string) => keys.has(slot);
  },
  page(catalog: ThemeTranslationCatalog) {
    const declared = [
      ...declaredSlots(catalog.layout.slots),
      ...catalog.templates.flatMap((template) => declaredSlots(template.slots)),
    ];
    if (!declared.length) return undefined;
    const page = new Set(declared.filter((slot) => slot.scope === "page").map((slot) => slot.key));
    const elsewhere = new Set(declared.filter((slot) => slot.scope !== "page").map((slot) => slot.key));
    return (slot: string) => page.has(slot) || !elsewhere.has(slot);
  },
} satisfies Record<ThemeSlotScope, (
  catalog: ThemeTranslationCatalog,
  owner: ThemeTranslationComponent | undefined,
) => ((slot: string) => boolean) | undefined>;

export function mergeThemeTranslation(source: JsonValue | null, translated: JsonValue | undefined): JsonValue | null {
  if (!translated || typeof translated !== "object" || Array.isArray(translated)) return source;
  if (!source || typeof source !== "object" || Array.isArray(source)) return translated;
  return mergeValue(source, translated);
}

export function pickThemeTranslation(mask: JsonValue, translated: JsonValue | undefined): JsonValue | undefined {
  if (translated === undefined) return undefined;
  if (typeof mask === "string") return typeof translated === "string" ? translated : undefined;
  if (Array.isArray(mask)) {
    if (!Array.isArray(translated)) return undefined;
    const items = mask.map((item, index) => index < translated.length ? pickThemeTranslation(item, translated[index] as JsonValue) : undefined);
    if (items.every((item) => item === undefined)) return undefined;
    return items.map((item, index) => item ?? mask[index]);
  }
  if (!isRecord(mask)) return undefined;
  if (Array.isArray(translated)) {
    const identified: Record<string, JsonValue> = {};
    for (const [id, item] of Object.entries(mask)) {
      const found = translated.find((entry) => stableId(entry) === id);
      if (!found) continue;
      const picked = pickThemeTranslation(item, found);
      if (picked !== undefined) identified[id] = picked;
    }
    return Object.keys(identified).length ? identified : undefined;
  }
  if (!isRecord(translated)) return undefined;
  const result: Record<string, JsonValue> = {};
  for (const [key, item] of Object.entries(mask)) {
    if (!(key in translated)) continue;
    const picked = pickThemeTranslation(item, translated[key]);
    if (picked !== undefined) result[key] = picked;
  }
  return Object.keys(result).length ? result : undefined;
}

function component(value: unknown): ThemeTranslationComponent {
  const record = asRecord(value);
  return { settings: readFields(record?.settings), messages: readMessages(record?.messages), slots: readSlots(record?.slots) };
}

function templateComponent(value: unknown) {
  const record = asRecord(value);
  const key = text(record?.key);
  if (!key) return [];
  return [{ key, settings: readFields(record?.settings), messages: readMessages(record?.messages), slots: readSlots(record?.slots) }];
}

function sectionComponent(value: unknown) {
  const record = asRecord(value);
  const key = text(record?.key);
  if (!key) return [];
  return [{ key, settings: readFields(record?.settings), messages: readMessages(record?.messages) }];
}

function readSlots(value: unknown): ThemeTranslationSlot[] {
  return arrays(value).flatMap((item) => {
    const record = asRecord(item);
    const key = text(record?.key);
    const scope = text(record?.scope);
    if (!key || (scope !== "layout" && scope !== "template" && scope !== "page")) return [];
    return [{ key, scope }];
  });
}

function readFields(value: unknown): ThemeTranslationField[] {
  return arrays(value).flatMap(readField);
}

function readField(value: unknown): ThemeTranslationField[] {
  const record = asRecord(value);
  const id = text(record?.id);
  const type = text(record?.type);
  if (!id || !type) return [];
  const items = asRecord(record?.items);
  const itemType = text(items?.type);
  const legacy = asRecord(record?.legacyTranslation);
  const itemTextKeys = arrays(legacy?.itemTextKeys).map(text).filter(Boolean);
  const textKey = text(legacy?.textKey);
  const plainText = legacy?.plainText === true;
  return [{
    type,
    id,
    ...(record?.locale === true ? { locale: true } : {}),
    ...(itemTextKeys.length || textKey || plainText ? { legacyTranslation: { itemTextKeys, textKey, plainText } } : {}),
    ...(Array.isArray(record?.fields) ? { fields: readFields(record.fields) } : {}),
    ...(itemType ? {
      items: {
        type: itemType,
        ...(items?.locale === true ? { locale: true } : {}),
        ...(Array.isArray(items?.fields) ? { fields: readFields(items.fields) } : {}),
      },
    } : {}),
  }];
}

function projectFields(fields: readonly ThemeTranslationField[] | undefined, value: unknown): Record<string, JsonValue> | undefined {
  if (!fields?.length || !isRecord(value)) return undefined;
  const result: Record<string, JsonValue> = {};
  for (const field of fields) {
    const source = Object.hasOwn(value, field.id) ? value[field.id] : undefined;
    const projected = projectField(field, source);
    if (projected !== undefined) {
      result[field.id] = projected;
      continue;
    }
    if (!field.locale || !field.legacyTranslation) continue;
    const { itemTextKeys, textKey, plainText } = field.legacyTranslation;
    if (plainText && typeof source === "string" && source.trim()) {
      result[field.id] = source;
    } else if (textKey && Object.hasOwn(value, textKey) && typeof value[textKey] === "string" && value[textKey].trim()) {
      result[textKey] = value[textKey];
    } else if (Array.isArray(source) && itemTextKeys?.length) {
      const items = source.map(item => {
        if (!isRecord(item)) return {};
        const key = itemTextKeys.find(key => Object.hasOwn(item, key) && typeof item[key] === "string" && item[key].trim());
        return key ? { [key]: item[key] } : {};
      });
      if (items.some(item => Object.keys(item).length)) result[field.id] = items;
    }
  }
  return Object.keys(result).length ? result : undefined;
}

type ThemeProjector = (field: ThemeTranslationField, value: unknown) => JsonValue | undefined;

const skipThemeValue: ThemeProjector = () => undefined;
const projectLocaleString: ThemeProjector = (field, value) => field.locale === true && typeof value === "string" ? value : undefined;
const projectLocaleCode: ThemeProjector = (field, value) => field.locale === true ? textPart(value, "content") : undefined;
const projectLocaleDocument: ThemeProjector = (field, value) => field.locale === true ? documentPart(value) : undefined;
const projectLocaleJson: ThemeProjector = (field, value) => field.locale === true && isJson(value) ? value : undefined;

const themeProjectionHandlers = {
  fields: (field, value) => projectFields(field.fields, value),
  array: (field, value) => projectArray(field, value),
  tree: (field, value) => projectTree(field, value),
  string: projectLocaleString,
  code: projectLocaleCode,
  document: projectLocaleDocument,
  json: projectLocaleJson,
  skip: skipThemeValue,
} satisfies Record<CmsTranslationProjection, ThemeProjector>;

function projectField(field: ThemeTranslationField, value: unknown): JsonValue | undefined {
  if (!isCmsValueTypeName(field.type)) return undefined;
  return themeProjectionHandlers[cmsValueTypeTranslation(field.type)](field, value);
}

function projectArray(field: ThemeTranslationField, value: unknown): JsonValue | undefined {
  if (!Array.isArray(value) || !field.items) return undefined;
  const item = field.items;
  if (isCmsValueProjection(item.type, "fields") || item.fields?.length) {
    const projected = value.map((entry) => ({
      id: stableId(entry),
      value: projectFields(item.fields, entry) ?? {},
    }));
    if (!projected.some((entry) => Object.keys(entry.value).length > 0)) return undefined;
    return projectIdentified(projected);
  }
  const projected = value.map((entry) => projectField({ type: item.type, id: "item", ...(item.locale ? { locale: true } : {}) }, entry));
  if (projected.every((entry) => entry === undefined)) return undefined;
  return projected.map((entry) => entry ?? "");
}

function projectTree(field: ThemeTranslationField, value: unknown): JsonValue | undefined {
  if (!Array.isArray(value)) return undefined;
  const nodes = value.map((node) => projectTreeNode(field, node));
  if (!nodes.some((node) => node.hasText)) return undefined;
  if (nodes.every((node) => node.id)) {
    const identified: Record<string, JsonValue> = {};
    for (const node of nodes) {
      if (node.id && node.hasText) identified[node.id] = node.value;
    }
    return Object.keys(identified).length ? identified : undefined;
  }
  return nodes.map((node) => node.value);
}

function projectTreeNode(field: ThemeTranslationField, value: unknown): { id?: string; hasText: boolean; value: JsonValue } {
  const record = isRecord(value) ? value : {};
  const fields = projectFields(field.fields, record) ?? {};
  const children = Array.isArray(record.children) ? projectTree(field, record.children) : undefined;
  const projected: Record<string, JsonValue> = { ...fields };
  if (children !== undefined) projected.children = children;
  return {
    id: stableId(record),
    hasText: Object.keys(fields).length > 0 || children !== undefined,
    value: projected,
  };
}

function readMessages(value: unknown): Readonly<Record<string, string>> {
  const messages: Record<string, string> = {};
  for (const item of arrays(value)) {
    const record = asRecord(item);
    if (!record || record.type !== "message") continue;
    const id = text(record.id);
    if (!id || typeof record.default !== "string") continue;
    messages[id] = record.default;
  }
  return messages;
}

function projectMessages(value: unknown, defaults?: Readonly<Record<string, string>>): JsonValue | undefined {
  const result: Record<string, JsonValue> = { ...defaults };
  if (isRecord(value)) {
    for (const [key, item] of Object.entries(value)) {
      if (typeof item === "string") result[key] = item;
    }
  }
  return Object.keys(result).length ? result : undefined;
}

function declaredSlots(slots: readonly ThemeTranslationSlot[] | undefined) {
  return slots ?? [];
}

function projectSlots(
  value: unknown,
  sections: ReadonlyMap<string, ThemeTranslationComponent>,
  slotsAllowed?: (slot: string) => boolean,
): JsonValue | undefined {
  if (!isRecord(value)) return undefined;
  const result: Record<string, JsonValue> = {};
  for (const [slot, items] of Object.entries(value)) {
    if (slotsAllowed && !slotsAllowed(slot)) continue;
    if (!Array.isArray(items)) continue;
    const projected = items.map((item) => ({ id: stableId(item), value: projectSection(item, sections) }));
    if (!projected.some((item) => Object.keys(item.value).length > 0)) continue;
    result[slot] = projectIdentified(projected);
  }
  return Object.keys(result).length ? result : undefined;
}

function projectIdentified(items: readonly { id?: string; value: Record<string, JsonValue> }[]): JsonValue {
  if (items.every((item) => item.id)) {
    const identified: Record<string, JsonValue> = {};
    for (const item of items) {
      if (item.id && Object.keys(item.value).length > 0) identified[item.id] = item.value;
    }
    return identified;
  }
  return items.map((item) => item.value);
}

function stableId(value: unknown) {
  if (!isRecord(value) || typeof value.id !== "string" || !value.id) return undefined;
  return value.id;
}

function projectSection(value: unknown, sections: ReadonlyMap<string, ThemeTranslationComponent>): Record<string, JsonValue> {
  if (!isRecord(value) || typeof value.key !== "string") return {};
  const definition = sections.get(value.key);
  const result: Record<string, JsonValue> = {};
  const settings = definition ? projectFields(definition.settings, value.settings) : undefined;
  const messages = projectMessages(value.messages, definition?.messages);
  if (settings) result.settings = settings;
  if (messages) result.messages = messages;
  return result;
}

function textPart(value: unknown, key: "value" | "content"): JsonValue | undefined {
  if (!isRecord(value) || typeof value[key] !== "string") return undefined;
  return { [key]: value[key] };
}

function documentPart(value: unknown): JsonValue | undefined {
  if (!isRecord(value)) return undefined;
  if (typeof value.content === "string") return { content: value.content };
  if (Array.isArray(value.content) && isJson(value.content)) return { content: value.content };
  return undefined;
}

function mergeValue(source: JsonValue, translated: JsonValue): JsonValue {
  if (translated === null || (typeof translated === "string" && !translated.trim())) return source;
  if (typeof translated === "string") return translated;
  if (Array.isArray(source) && Array.isArray(translated)) {
    return source.map((item, index) => index < translated.length ? mergeValue(item, translated[index] as JsonValue) : item);
  }
  if (Array.isArray(source) && isRecord(translated)) return mergeIdentified(source, translated);
  if (isRecord(source) && isRecord(translated)) {
    const result: Record<string, JsonValue> = { ...source };
    for (const [key, item] of Object.entries(translated)) {
      result[key] = key in source ? mergeValue(source[key] as JsonValue, item) : item;
    }
    return result;
  }
  return translated;
}

function mergeIdentified(source: readonly JsonValue[], translated: Record<string, JsonValue>): JsonValue {
  return source.map((item) => {
    const id = stableId(item);
    const next = id ? translated[id] : undefined;
    if (!next || typeof next !== "object" || Array.isArray(next)) return item;
    return mergeValue(item, next);
  });
}

function arrays(value: unknown) {
  return Array.isArray(value) ? value : [];
}

function asRecord(value: unknown) {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function isRecord(value: unknown): value is Record<string, JsonValue> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isJson(value: unknown): value is JsonValue {
  if (value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean") return true;
  if (Array.isArray(value)) return value.every(isJson);
  if (!isRecord(value)) return false;
  return Object.values(value).every(isJson);
}

function text(value: unknown) {
  return typeof value === "string" && value.trim() ? value.trim() : "";
}
