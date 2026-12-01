import { readHiddens } from "./hiddens.ts";
import { asRecord } from "./refs.ts";
import type { PagePayload } from "./payload.ts";

const renderPayloads = new WeakMap<object, ReadonlyMap<string, PagePayload>>();

export function setSectionRenderPayloads(locals: object, payloads: ReadonlyMap<string, PagePayload>) {
  renderPayloads.set(locals, payloads);
}

export function sectionRenderPayload(locals: object, id: string | undefined) {
  return id ? renderPayloads.get(locals)?.get(id) : undefined;
}

export type SectionInstance = Readonly<{
  id?: string;
  key: string;
  setting: Readonly<Record<string, unknown>>;
  settingBinds?: Readonly<Record<string, unknown>>;
  messages?: Readonly<Record<string, unknown>>;
}>;

export function sectionAnchor(id: string | undefined) {
  return id && /^[a-z]{3}$/.test(id) ? id : undefined;
}

export function slotInstances(document: unknown, name: string, fallback: readonly string[]): readonly SectionInstance[] {
  const stored = readSlot(document, name);
  if (stored) return stored;
  return fallback.map((key) => ({ key, setting: {} }));
}

export function pageSlot(template: unknown, page: unknown, name: string, fallback: readonly string[]): readonly SectionInstance[] {
  const pageSlots = readSlot(page, name);
  if (pageSlots) return pageSlots;
  return slotInstances(template, name, fallback);
}

function readSlot(document: unknown, name: string): SectionInstance[] | undefined {
  const slots = asRecord(asRecord(document)?.slots);
  if (!slots || !Object.hasOwn(slots, name) || !Array.isArray(slots[name])) return undefined;
  const hidden = readHiddens(document);
  if (hidden.includes(name)) return [];
  const section = `${name}:`;
  return instances(slots[name]).filter((item) => !item.id || !hidden.includes(section + item.id));
}

function instances(value: unknown): SectionInstance[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const record = asRecord(item);
    if (!record) return [];
    const key = typeof record.key === "string" ? record.key : "";
    if (!key || key === "section") return [];
    const setting = asRecord(record.setting) ?? {};
    const settingBinds = asRecord(record.settingBinds);
    const id = typeof record.id === "string" && record.id ? record.id : undefined;
    const messages = asRecord(record.messages);
    return [{
      key,
      setting,
      ...(settingBinds && Object.keys(settingBinds).length ? { settingBinds } : {}),
      ...(id ? { id } : {}),
      ...(messages && Object.keys(messages).length ? { messages } : {}),
    }];
  });
}
