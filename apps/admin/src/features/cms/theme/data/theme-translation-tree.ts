import type { ThemeDocumentScope } from "../../contract/theme-scope.ts";
import { cmsValueTypeTranslation, type CmsTranslationProjection } from "../../contract/translation-projection.ts";
import { isCmsValueTypeName } from "../../contract/value-type.ts";
import {
  messageRecord,
  type LayoutDefinition,
  type SectionDefinition,
  type SettingField,
  type SlotDefinition,
  type TemplateDefinition,
} from "./settings";

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type JsonRecord = { [key: string]: Json };

export type ThemeTranslationScope = ThemeDocumentScope;

export function themeTranslationTree(input: {
  contentJson: string;
  scope: ThemeTranslationScope;
  layout: LayoutDefinition;
  templates: readonly TemplateDefinition[];
  templateKey?: string;
  sections: readonly SectionDefinition[];
}): JsonRecord {
  const content = parseContent(input.contentJson);
  const sections = new Map(input.sections.map((section) => [section.key, section]));
  const template = themeScopeTemplates[input.scope](input);
  const owner = themeScopeOwners[input.scope](input, template);
  return projectContent(content, owner, sections, themeSlotAllowances[input.scope](input, template));
}

const themeScopeTemplates = {
  layout: () => undefined,
  template: (input: { templates: readonly TemplateDefinition[]; templateKey?: string }) => matchTemplate(input.templates, input.templateKey),
  page: () => undefined,
} satisfies Record<ThemeTranslationScope, (input: { templates: readonly TemplateDefinition[]; templateKey?: string }) => TemplateDefinition | undefined>;

const themeScopeOwners = {
  layout: (input: { layout: LayoutDefinition }) => input.layout,
  template: (input: { layout: LayoutDefinition }, template: TemplateDefinition | undefined) => {
    void input;
    return template;
  },
  page: (input: { layout: LayoutDefinition }, template: TemplateDefinition | undefined) => {
    void input;
    return template;
  },
} satisfies Record<ThemeTranslationScope, (input: { layout: LayoutDefinition }, template: TemplateDefinition | undefined) => { settings: readonly SettingField[]; messages: readonly SettingField[] } | undefined>;

const themeSlotAllowances = {
  layout: (input: { layout: LayoutDefinition }) => declared(input.layout.slots, "layout"),
  template: (input: { layout: LayoutDefinition; templates: readonly TemplateDefinition[] }, template: TemplateDefinition | undefined) => {
    void input;
    return declared(template?.slots ?? [], "template");
  },
  page: (input: { layout: LayoutDefinition; templates: readonly TemplateDefinition[] }) => {
    const slots = [...input.layout.slots, ...input.templates.flatMap((item) => item.slots)];
    if (!slots.length) return undefined;
    const page = new Set(slots.filter((slot) => slot.scope === "page").map((slot) => slot.key));
    const elsewhere = new Set(slots.filter((slot) => slot.scope !== "page").map((slot) => slot.key));
    return (slot: string) => page.has(slot) || !elsewhere.has(slot);
  },
} satisfies Record<ThemeTranslationScope, (
  input: { layout: LayoutDefinition; templates: readonly TemplateDefinition[] },
  template: TemplateDefinition | undefined,
) => ((slot: string) => boolean) | undefined>;

function matchTemplate(templates: readonly TemplateDefinition[], templateKey: string | undefined) {
  if (!templateKey) return undefined;
  const exact = templates.find((template) => template.key === templateKey);
  if (exact) return exact;
  return templates
    .filter((template) => templateKey.startsWith(`${template.key}.`))
    .sort((left, right) => right.key.length - left.key.length)[0];
}

function parseContent(contentJson: string): JsonRecord {
  try {
    const parsed = JSON.parse(contentJson) as unknown;
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function declared(slots: readonly SlotDefinition[], scope: SlotDefinition["scope"]) {
  if (!slots.length) return undefined;
  const allowed = new Set(slots.filter((slot) => slot.scope === scope).map((slot) => slot.key));
  return (slot: string) => allowed.has(slot);
}

function projectContent(
  content: JsonRecord,
  owner: { settings: readonly SettingField[]; messages: readonly SettingField[] } | undefined,
  sections: ReadonlyMap<string, SectionDefinition>,
  slotsAllowed?: (slot: string) => boolean,
): JsonRecord {
  const result: JsonRecord = {};
  const settings = owner ? projectFields(owner.settings, content.settings) : undefined;
  const messages = projectMessages(content.messages, owner ? messageRecord(owner.messages) : undefined);
  const slots = projectSlots(content.slots, sections, slotsAllowed);
  if (settings) result.settings = settings;
  if (messages) result.messages = messages;
  if (slots) result.slots = slots;
  return result;
}

function projectSection(value: JsonRecord, sections: ReadonlyMap<string, SectionDefinition>): JsonRecord {
  if (typeof value.key !== "string") return {};
  const definition = sections.get(value.key);
  const result: JsonRecord = {};
  const settings = definition ? projectFields(definition.settings, value.settings) : undefined;
  const messages = projectMessages(value.messages, definition ? messageRecord(definition.messages) : undefined);
  if (settings) result.settings = settings;
  if (messages) result.messages = messages;
  return result;
}

function projectFields(fields: readonly SettingField[], value: unknown): JsonRecord | undefined {
  if (!fields.length || !isRecord(value)) return undefined;
  const result: JsonRecord = {};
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

type SettingProjector = (field: SettingField, value: unknown) => Json | undefined;

const skipSetting: SettingProjector = () => undefined;
const projectLocaleString: SettingProjector = (field, value) => field.locale === true && typeof value === "string" ? value : undefined;
const projectLocaleCode: SettingProjector = (field, value) => field.locale === true ? textPart(value, "content") : undefined;
const projectLocaleDocument: SettingProjector = (field, value) => field.locale === true ? documentPart(value) : undefined;
const projectLocaleJson: SettingProjector = (field, value) => field.locale === true && isJson(value) ? value : undefined;

const settingProjectionHandlers = {
  fields: (field, value) => projectFields(field.fields ?? [], value),
  array: (field, value) => projectArray(field, value),
  tree: (field, value) => projectTree(field, value),
  string: projectLocaleString,
  code: projectLocaleCode,
  document: projectLocaleDocument,
  json: projectLocaleJson,
  skip: skipSetting,
} satisfies Record<CmsTranslationProjection, SettingProjector>;

function projectField(field: SettingField, value: unknown): Json | undefined {
  if (!isCmsValueTypeName(field.type)) return skipSetting(field, value);
  return settingProjectionHandlers[cmsValueTypeTranslation(field.type)](field, value);
}

function projectArray(field: SettingField, value: unknown): Json | undefined {
  if (!Array.isArray(value)) return undefined;
  const nested = field.items?.fields;
  if (nested?.length) {
    const projected = value.map((entry) => ({ id: stableId(entry), value: projectFields(nested, entry) ?? {} }));
    if (!projected.some((entry) => Object.keys(entry.value).length > 0)) return undefined;
    return projectIdentified(projected);
  }
  const item = field.itemValue;
  if (!item) return undefined;
  const projected = value.map((entry) => projectField({ ...item, id: item.id || "item" }, entry));
  if (projected.every((entry) => entry === undefined)) return undefined;
  return projected.map((entry) => entry ?? "");
}

function projectTree(field: SettingField, value: unknown): Json | undefined {
  if (!Array.isArray(value)) return undefined;
  const nodes = value.map((node) => projectTreeNode(field, node));
  if (!nodes.some((node) => node.hasText)) return undefined;
  if (nodes.every((node) => node.id)) {
    const identified: JsonRecord = {};
    for (const node of nodes) {
      if (node.id && node.hasText) identified[node.id] = node.value;
    }
    return Object.keys(identified).length ? identified : undefined;
  }
  return nodes.map((node) => node.value);
}

function projectTreeNode(field: SettingField, value: unknown): { id?: string; hasText: boolean; value: JsonRecord } {
  const record = isRecord(value) ? value : {};
  const fields = projectFields(field.fields ?? [], record) ?? {};
  const children = Array.isArray(record.children) ? projectTree(field, record.children) : undefined;
  const projected: JsonRecord = { ...fields };
  if (children !== undefined) projected.children = children;
  return {
    id: stableId(record),
    hasText: Object.keys(fields).length > 0 || children !== undefined,
    value: projected,
  };
}

function projectMessages(value: unknown, defaults?: Readonly<Record<string, string>>): JsonRecord | undefined {
  const result: JsonRecord = { ...(defaults ?? {}) };
  if (isRecord(value)) {
    for (const [key, item] of Object.entries(value)) {
      if (typeof item === "string") result[key] = item;
    }
  }
  return Object.keys(result).length ? result : undefined;
}

function projectSlots(
  value: unknown,
  sections: ReadonlyMap<string, SectionDefinition>,
  allow?: (slot: string) => boolean,
): JsonRecord | undefined {
  if (!isRecord(value)) return undefined;
  const result: JsonRecord = {};
  for (const [slot, items] of Object.entries(value)) {
    if (allow && !allow(slot)) continue;
    if (!Array.isArray(items)) continue;
    const projected = items.map((item) => ({ id: stableId(item), value: isRecord(item) ? projectSection(item, sections) : {} }));
    if (!projected.some((item) => Object.keys(item.value).length > 0)) continue;
    result[slot] = projectIdentified(projected);
  }
  return Object.keys(result).length ? result : undefined;
}

function projectIdentified(items: readonly { id?: string; value: JsonRecord }[]): Json {
  if (items.every((item) => item.id)) {
    const identified: JsonRecord = {};
    for (const item of items) {
      if (item.id && Object.keys(item.value).length > 0) identified[item.id] = item.value;
    }
    return identified;
  }
  return items.map((item) => item.value);
}

function textPart(value: unknown, key: "value" | "content"): JsonRecord | undefined {
  if (!isRecord(value) || typeof value[key] !== "string") return undefined;
  return { [key]: value[key] };
}

function documentPart(value: unknown): JsonRecord | undefined {
  if (!isRecord(value)) return undefined;
  if (typeof value.content === "string") return { content: value.content };
  if (Array.isArray(value.content) && isJson(value.content)) return { content: value.content };
  return undefined;
}

function stableId(value: unknown) {
  if (!isRecord(value) || typeof value.id !== "string" || !value.id) return undefined;
  return value.id;
}

function isRecord(value: unknown): value is JsonRecord {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isJson(value: unknown): value is Json {
  if (value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean") return true;
  if (Array.isArray(value)) return value.every(isJson);
  if (!isRecord(value)) return false;
  return Object.values(value).every(isJson);
}
