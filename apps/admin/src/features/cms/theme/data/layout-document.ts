import { t, msg } from "@admin/common/i18n";
import { isParagraphSetting, omitStoredParagraphValues } from "../../contract/setting-content.ts";
import { readDocumentJson, stringifyDocument } from "./document-json.ts";
import { fromFormValues, isExactSettingRecord, toFormValues, type SettingField } from "./settings.ts";

type SettingDocumentDefinition = {
  settings: SettingField[];
  messages: readonly SettingField[];
};

export type LayoutDocument = {
  raw: Record<string, unknown>;
  settings: Record<string, unknown>;
  messages: Record<string, string>;
};

export function layoutFormFields(definition: SettingDocumentDefinition): SettingField[] {
  assertMessagesDoNotOverlapSettings(definition);
  return [...definition.settings];
}

export function layoutFormValues(definition: SettingDocumentDefinition, document: LayoutDocument) {
  return toFormValues(definition.settings, document.settings);
}

const messageFieldId = (index: number) => `message_${index}`;

export function layoutMessageFields(messages: readonly SettingField[]): SettingField[] {
  return messages.map((field, index) => isParagraphSetting(field) ? field : { ...field, id: messageFieldId(index) });
}

export function layoutMessageValues(messages: readonly SettingField[], document: LayoutDocument) {
  const stored: Record<string, unknown> = {};
  messages.forEach((field, index) => {
    if (isParagraphSetting(field)) return;
    const value = document.messages[field.id];
    stored[messageFieldId(index)] = typeof value === "string" ? value : field.default;
  });
  return toFormValues(layoutMessageFields(messages), stored);
}

export function layoutContentJson(definition: SettingDocumentDefinition, formValues: Record<string, unknown>, document: LayoutDocument) {
  return layoutDraftContent(definition, formValues, document).contentJson;
}

export function layoutMessagesContentJson(definition: SettingDocumentDefinition, formValues: Record<string, unknown>, document: LayoutDocument) {
  return layoutMessagesDraftContent(definition, formValues, document).contentJson;
}

export function layoutDraftContent(definition: SettingDocumentDefinition, formValues: Record<string, unknown>, document: LayoutDocument, changedName?: string) {
  const record = layoutDraftRecord(definition, formValues, document, changedName);
  return { contentJson: stringifyDocument(record), slotsUnchanged: record.slots === document.raw.slots };
}

export function layoutMessagesDraftContent(definition: SettingDocumentDefinition, formValues: Record<string, unknown>, document: LayoutDocument) {
  const record = layoutMessagesDraftRecord(definition, formValues, document);
  return { contentJson: stringifyDocument(record), slotsUnchanged: record.slots === document.raw.slots };
}

export function layoutDraftRecord(definition: SettingDocumentDefinition, formValues: Record<string, unknown>, document: LayoutDocument, changedName?: string) {
  const settings = fromFormValues(definition.settings, formValues, document.settings, changedName, true);
  const messages = documentMessages(definition, document);
  if (settings === document.raw.settings && messages === document.raw.messages) return document.raw;
  return cleanedRecord({ ...document.raw, settings, messages });
}

export function layoutMessagesDraftRecord(definition: SettingDocumentDefinition, formValues: Record<string, unknown>, document: LayoutDocument) {
  return cleanedRecord({ ...document.raw, messages: readMessageForm(definition.messages, formValues) });
}

function cleanedRecord(next: Record<string, unknown>) {
  const cleaned = omitStoredParagraphValues(next);
  return isRecord(cleaned) ? cleaned : next;
}

export function readDocumentSettingBinds(raw: Record<string, unknown>): Record<string, string> {
  const source = raw.settingBinds;
  if (!isRecord(source)) return {};
  const binds: Record<string, string> = {};
  for (const [key, value] of Object.entries(source)) {
    if (typeof value === "string") binds[key] = value;
  }
  return binds;
}

export function withDocumentSettingBinds(raw: Record<string, unknown>, binds: Record<string, string>) {
  const next = { ...raw };
  if (Object.keys(binds).length === 0) delete next.settingBinds;
  else next.settingBinds = binds;
  const settings = raw.settings;
  const compatibility = isRecord(settings) ? settings.settingBindCompatibility : undefined;
  if (isRecord(settings) && isRecord(compatibility)) {
    const previous = readDocumentSettingBinds(raw);
    const entries = Object.entries(compatibility);
    const retained = entries.filter(([path]) => {
      if (!Object.hasOwn(previous, path) || !Object.hasOwn(binds, path)) return false;
      const expression = binds[path]?.trim();
      return Boolean(expression) && expression === previous[path]?.trim();
    });
    if (retained.length !== entries.length) {
      const updated = { ...settings };
      if (retained.length) updated.settingBindCompatibility = Object.fromEntries(retained);
      else delete updated.settingBindCompatibility;
      next.settings = updated;
    }
  }
  return next;
}

export function documentWithConverted(source: LayoutDocument, converted: LayoutDocument): LayoutDocument {
  return {
    raw: source.raw,
    settings: isExactSettingRecord(source.settings) ? source.settings : converted.settings,
    messages: sameMessageOverlay(source.messages, converted.messages) ? source.messages : { ...source.messages, ...converted.messages },
  };
}

export function readLayoutDocument(contentJson: string): LayoutDocument {
  let parsed: Record<string, unknown>;
  try {
    parsed = readDocumentJson(contentJson);
  } catch {
    throw new Error(msg("Invalid theme content"));
  }
  if (!isRecord(parsed)) throw new Error(msg("Invalid theme content"));
  if (!isRecord(parsed.slots)) throw new Error(msg("Invalid theme content"));
  const settings = isRecord(parsed.settings) ? parsed.settings : {};
  return { raw: parsed, settings, messages: readStringRecord(parsed.messages) };
}

const acceptedMessages = new WeakMap<object, WeakSet<object>>();
const keyCounts = new WeakMap<object, number>();
const filteredStringRecords = new WeakMap<object, Record<string, string>>();
const emptyStringRecord: Record<string, string> = {};

export function readStringRecord(value: unknown): Record<string, string> {
  if (!isRecord(value)) return emptyStringRecord;
  const cached = filteredStringRecords.get(value);
  if (cached) return cached;
  for (const key in value) {
    if (!Object.hasOwn(value, key) || typeof value[key] === "string") continue;
    const next: Record<string, string> = {};
    for (const item in value) {
      if (!Object.hasOwn(value, item)) continue;
      const entry = value[item];
      if (typeof entry === "string") next[item] = entry;
    }
    filteredStringRecords.set(value, next);
    return next;
  }
  return value as Record<string, string>;
}

function documentMessages(definition: SettingDocumentDefinition, document: LayoutDocument) {
  const current = document.raw.messages;
  if (isRecord(current) && current === document.messages && acceptedMessages.get(definition)?.has(current)) return current;
  if (isRecord(current) && sameStoredMessages(current, definition, document)) {
    if (current === document.messages) rememberMessages(definition, current);
    return current;
  }
  const messages: Record<string, string> = {};
  for (const field of definition.messages) {
    if (isParagraphSetting(field)) continue;
    messages[field.id] = messageValue(field, document);
  }
  rememberMessages(definition, messages);
  return messages;
}

function rememberMessages(definition: object, messages: object) {
  let known = acceptedMessages.get(definition);
  if (!known) {
    known = new WeakSet();
    acceptedMessages.set(definition, known);
  }
  known.add(messages);
}

function sameMessageOverlay(source: Record<string, string>, overlay: Record<string, string>) {
  for (const key in overlay) {
    if (Object.hasOwn(overlay, key) && source[key] !== overlay[key]) return false;
  }
  return true;
}

function sameStoredMessages(current: Record<string, unknown>, definition: SettingDocumentDefinition, document: LayoutDocument) {
  let count = 0;
  for (const field of definition.messages) {
    if (isParagraphSetting(field)) continue;
    count += 1;
    if (current[field.id] !== messageValue(field, document)) return false;
  }
  return recordKeyCount(current) === count;
}

function recordKeyCount(record: object) {
  const cached = keyCounts.get(record);
  if (cached !== undefined) return cached;
  let count = 0;
  for (const key in record) if (Object.hasOwn(record, key)) count += 1;
  keyCounts.set(record, count);
  return count;
}

function messageValue(field: SettingDocumentDefinition["messages"][number], document: LayoutDocument) {
  const stored = document.messages[field.id];
  return typeof stored === "string" ? stored : typeof field.default === "string" ? field.default : "";
}

function readMessageForm(messages: readonly SettingField[], formValues: Record<string, unknown>) {
  const read = fromFormValues(layoutMessageFields(messages), formValues, {});
  const next: Record<string, string> = {};
  messages.forEach((field, index) => {
    if (isParagraphSetting(field)) return;
    const value = read[messageFieldId(index)];
    if (typeof value !== "string") throw new Error(t("Message {field} is missing", { field: field.id }));
    next[field.id] = value;
  });
  return next;
}

function assertMessagesDoNotOverlapSettings(definition: SettingDocumentDefinition) {
  if (definition.settings.some((field) => field.id === "messages" || field.id.startsWith("messages."))) {
    throw new Error(msg("Settings overlap the messages object"));
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
