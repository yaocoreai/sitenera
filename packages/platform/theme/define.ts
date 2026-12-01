import { isPointArea, pointListLimitsValid, validatePointDefaults } from "./point.ts";
import { moduleKeyPattern } from "./manifest.ts";
import { resolveTemplateExpressionValue, TemplateValueError } from "./template.ts";

type SettingValueDefinition = Readonly<{
  type: string;
  id: string;
  label: string;
  description?: string;
  required?: boolean;
  default?: unknown;
  options?: readonly Readonly<{ label: string; value: string | number }>[];
  legacyOptions?: readonly Readonly<{ label: string; value: string | number }>[];
  reference?: string;
  assetTypes?: readonly ("file" | "image" | "audio" | "video")[];
  module?: string | readonly string[];
  locale?: boolean;
  legacyTranslation?: Readonly<{ itemTextKeys?: readonly string[]; textKey?: string; plainText?: boolean }>;
  /** Editor visibility. Stored values stay put when the field is hidden. */
  visibleWhen?: Readonly<{
    all?: readonly Readonly<{ field: string; operator: any; value?: unknown }>[];
    any?: readonly Readonly<{ field: string; operator: any; value?: unknown }>[];
  }>;
  min?: number;
  max?: number;
  step?: number;
  /** Shown beside a slider. Not stored as part of the number. */
  unit?: string;
  area?: string;
  minItems?: number;
  maxItems?: number;
  fields?: readonly SettingDefinition[];
  items?: Readonly<{ type: string; fields?: readonly SettingDefinition[] }>;
}>;

/** Editor-only note. `content` may include Markdown links: [label](https://example.com). */
export type SettingParagraph = Readonly<{
  type: "paragraph";
  content: string;
  id?: undefined;
  label?: undefined;
  default?: undefined;
  fields?: undefined;
  items?: undefined;
}>;

export type SettingDefinition = SettingValueDefinition | SettingParagraph;

/** Editor copy. `default` is the source string stored under `id`. */
export type MessageDefinition = Readonly<{
  type: "message";
  id: string;
  default: string;
  label?: string;
  description?: string;
}>;

/** Editor-only note. Same Markdown links as a setting paragraph. Not stored. */
export type MessageParagraph = Readonly<{
  type: "paragraph";
  content: string;
}>;

export type MessageItem = MessageDefinition | MessageParagraph;

export type SlotDefinition = Readonly<{
  key: string;
  label: string;
  scope: any;
  groups: readonly string[];
  min?: number;
  max?: number;
}>;

export type LayoutDefinition = Readonly<{
  type: "layout";
  label: string;
  agentDescription?: string;
  settings: readonly SettingDefinition[];
  messages?: readonly MessageItem[];
  slots: readonly SlotDefinition[];
}>;

export type TemplateSchema = Readonly<{
  type: "template";
  label: string;
  agentDescription?: string;
  settings: readonly SettingDefinition[];
  messages?: readonly MessageItem[];
  slots: readonly SlotDefinition[];
  layout?: boolean;
}>;

export type TemplateDefinition = TemplateSchema & Readonly<{ key: string }>;

export type SectionSchema = Readonly<{
  type: "section";
  label: string;
  agentDescription?: string;
  groups: readonly string[];
  settings: readonly SettingDefinition[];
  messages?: readonly MessageItem[];
}>;

export type SectionDefinition = SectionSchema & Readonly<{ key: string }>;

export function defineLayout(definition: Omit<LayoutDefinition, "type">): LayoutDefinition {
  validateSettings(definition.settings);
  validateMessages(definition.label, definition.messages);
  validateSlots(definition.slots);
  return { type: "layout", ...definition };
}

export function defineTemplate(definition: Omit<TemplateSchema, "type">): TemplateSchema {
  validateSettings(definition.settings);
  validateMessages(definition.label, definition.messages);
  validateSlots(definition.slots);
  const layout = definition.layout ?? true;
  if (layout !== true && layout !== false) throw new Error(`Template ${definition.label} has an invalid layout flag`);
  return { type: "template", ...definition, layout };
}

export function requireTemplateSchema(value: unknown, file?: string): asserts value is TemplateSchema {
  const schema = value as Partial<TemplateSchema> | undefined;
  if (schema?.type !== "template" || typeof schema.label !== "string" || !Array.isArray(schema.settings)
    || !Array.isArray(schema.slots) || (schema.layout !== undefined && typeof schema.layout !== "boolean")) {
    const message = "Expected a default export from defineTemplate().";
    throw new Error(file ? `${file}: ${message}` : message);
  }
}

export function defineSection(definition: Omit<SectionSchema, "type">): SectionSchema {
  validateSettings(definition.settings);
  validateMessages(definition.label, definition.messages);
  if (!definition.groups.length) throw new Error(`Section ${definition.label} has no groups`);
  return { type: "section", ...definition };
}

export function defineCompatible(convert: {
  settings?: (settings: Record<string, unknown>) => Record<string, unknown>;
  messages?: (messages: Record<string, unknown>) => Record<string, unknown>;
}) {
  if (!isRecord(convert)) throw new Error("Theme compatible requires a settings or messages converter");
  const { settings, messages } = convert;
  if (settings !== undefined && typeof settings !== "function") throw new Error("Theme compatible settings converter is invalid");
  if (messages !== undefined && typeof messages !== "function") throw new Error("Theme compatible messages converter is invalid");
  if (!settings && !messages) throw new Error("Theme compatible requires a settings or messages converter");
  return (content: Record<string, unknown>) => {
    if (!isRecord(content)) return content;
    let next: Record<string, unknown> | undefined;
    if (settings && isRecord(content.settings)) {
      const converted = settings(content.settings);
      if (converted !== content.settings) next = { ...content, settings: converted };
    }
    const current = next ?? content;
    if (messages && isRecord(current.messages)) {
      const converted = messages(current.messages);
      if (converted !== current.messages) next = { ...current, messages: converted };
    }
    return next ?? content;
  };
}

const reservedMessageId = /^__paragraph_\d+$/;

/** Source strings keyed by message id. Paragraphs are omitted. */
export function messageDefaults(messages: readonly MessageItem[] | undefined): Record<string, string> {
  const defaults: Record<string, string> = {};
  for (const item of messages ?? []) {
    if (item.type !== "message") continue;
    defaults[item.id] = item.default;
  }
  return defaults;
}

function validateMessages(owner: string, messages: readonly MessageItem[] | undefined) {
  if (!messages) return;
  const ids = new Set<string>();
  for (const item of messages) {
    if (item.type === "paragraph") {
      const record = item as { content?: unknown; id?: unknown };
      if (typeof record.content !== "string" || !record.content.trim()) throw new Error(`${owner} paragraph message requires content`);
      if (record.id) throw new Error(`${owner} paragraph message cannot have an id`);
      continue;
    }
    if (typeof item.id !== "string" || !item.id || ids.has(item.id) || reservedMessageId.test(item.id)) {
      throw new Error(ids.has(item.id) ? `Duplicate message id: ${item.id}` : `Invalid message id: ${item.id}`);
    }
    ids.add(item.id);
    if (typeof item.default !== "string") throw new Error(`Message ${item.id} requires a default`);
    if (item.label !== undefined && (typeof item.label !== "string" || !item.label.trim())) throw new Error(`Message ${item.id} has an empty label`);
    if (item.description !== undefined && (typeof item.description !== "string" || !item.description.trim())) throw new Error(`Message ${item.id} has an empty description`);
  }
}

function validateSettings(settings: readonly SettingDefinition[]) {
  const ids = new Set<string>();
  for (const setting of settings) {
    if (rejectParagraph(setting)) continue;
    if (!setting.id || ids.has(setting.id)) throw new Error(`Duplicate setting id: ${setting.id}`);
    ids.add(setting.id);
    validateNestedSettings(setting);
  }
}

function validateNestedSettings(setting: SettingValueDefinition) {
  if (setting.type === "field" || setting.type === "fields") {
    const source = setting.module;
    const valid = setting.type === "field"
      ? typeof source === "string" && moduleKeyPattern.test(source)
      : Array.isArray(source) && new Set(source).size >= 2
        && source.every((key) => typeof key === "string" && moduleKeyPattern.test(key));
    if (!valid) {
      throw new Error(`Invalid field source module: ${setting.id}`);
    }
    if (setting.default != null && typeof setting.default !== "string") throw new Error(`Invalid field expression: ${setting.id}`);
    if (typeof setting.default === "string" && setting.default) {
      try {
        resolveTemplateExpressionValue(setting.default, {}, "http://localhost");
      } catch (error) {
        if (!(error instanceof TemplateValueError)) throw error;
      }
    }
  }
  if (setting.type === "point" || setting.type === "points") {
    if (!isPointArea(setting.area)) throw new Error(`Invalid point area: ${setting.id}`);
    if (setting.type === "points" && !pointListLimitsValid(setting)) throw new Error(`Invalid points item limits: ${setting.id}`);
  } else if (setting.area !== undefined) {
    throw new Error(`Only point and points settings can declare an area: ${setting.id}`);
  }
  for (const child of setting.fields ?? []) validateChildSetting(child);
  for (const child of setting.items?.fields ?? []) validateChildSetting(child);
  validatePointDefaults(setting, setting.default, setting.id);
}

function validateChildSetting(setting: SettingDefinition) {
  if (rejectParagraph(setting)) return;
  validateNestedSettings(setting);
}

function rejectParagraph(setting: SettingDefinition): setting is SettingParagraph {
  if (setting.type !== "paragraph") return false;
  const record = setting as { content?: unknown; id?: unknown };
  if (typeof record.content !== "string" || !record.content.trim()) throw new Error("Paragraph setting requires content");
  if (record.id) throw new Error("Paragraph setting cannot have an id");
  return true;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function validateSlots(slots: readonly SlotDefinition[]) {
  const keys = new Set<string>();
  for (const slot of slots) {
    if (!slot.key || keys.has(slot.key)) throw new Error(`Duplicate slot key: ${slot.key}`);
    if (!slot.groups.length) throw new Error(`Slot ${slot.key} has no groups`);
    keys.add(slot.key);
  }
}
