import { t } from "@admin/common/i18n/text.ts";
import type { DiySection } from "../components/types";
import { readDocumentJson, stringifyDocument } from "./document-json.ts";
import type { SlotDefinition } from "./settings";
import { msg } from "@admin/common/i18n";

export function readStoredSlotSections(input: {
  slots: readonly SlotDefinition[];
  themeContentJson?: string;
  templateContentJson: string;
  pageContentJson?: string;
  labels: ReadonlyMap<string, string>;
}): DiySection[] {
  const themeSlots = input.themeContentJson && input.slots.some((slot) => slot.scope === "layout")
    ? readSlots(input.themeContentJson, t("theme content"))
    : undefined;
  const templateSlots = input.slots.some((slot) => slot.scope === "template")
    ? readSlots(input.templateContentJson, t("template content"))
    : undefined;
  const pageSlots = input.pageContentJson && input.slots.some((slot) => slot.scope === "page")
    ? readSlots(input.pageContentJson, t("page content"))
    : undefined;
  return input.slots.flatMap((slot) => {
    const sources = { layout: themeSlots, template: templateSlots, page: pageSlots } satisfies Record<SlotDefinition["scope"], ReturnType<typeof readSlots> | undefined>;
    const source = sources[slot.scope];
    const stored = source?.[slot.key];
    const inherited = stored === undefined && slot.scope === "page"
      ? inheritedPageSlot(input.pageContentJson, input.templateContentJson, slot.key)?.items
      : undefined;
    const items = stored === undefined ? inherited?.filter(isSection) : stored;
    if (items === undefined) return [];
    if (!Array.isArray(items)) throw new Error(t("Invalid {scope} slot: {slot}", { scope: slot.scope, slot: slot.key }));
    return items.map((item) => readSection(item, slot, input.labels));
  });
}

function readSlots(contentJson: string, label: string) {
  let parsed: Record<string, unknown>;
  try {
    parsed = readDocumentJson(contentJson);
  } catch {
    throw new Error(t("Invalid {label}", { label }));
  }
  const slots = (parsed as { slots?: unknown }).slots;
  if (slots === undefined) return {};
  if (!slots || typeof slots !== "object" || Array.isArray(slots)) throw new Error(t("Invalid {label}", { label }));
  return slots as Record<string, unknown>;
}

type StoredSectionInput = { id: string; key: string; settings: Record<string, unknown>; settingBinds: Record<string, string>; messages: Record<string, string> };

export function appendStoredSections(
  contentJson: string,
  slotKey: string,
  sections: readonly StoredSectionInput[],
) {
  const raw = contentRecord(contentJson);
  const slots = { ...slotsOf(raw) };
  const current = slots[slotKey];
  if (current !== undefined && !Array.isArray(current)) throw new Error(t("Invalid slot: {slot}", { slot: slotKey }));
  slots[slotKey] = [...(current ?? []), ...sections];
  raw.slots = slots;
  return stringifyDocument(raw);
}

export function insertStoredSection(
  contentJson: string,
  slotKey: string,
  section: StoredSectionInput,
  afterId?: string,
  beforeId?: string,
) {
  const raw = contentRecord(contentJson);
  const slots = { ...slotsOf(raw) };
  const current = slots[slotKey];
  if (current !== undefined && !Array.isArray(current)) throw new Error(t("Invalid slot: {slot}", { slot: slotKey }));
  const items = current === undefined ? [] : [...current];
  if (items.some((item) => isSection(item) && item.id === section.id)) throw new Error(t("Duplicate section id in {slot}", { slot: slotKey }));
  const placed = placedIndex(items, afterId, beforeId);
  items.splice(placed, 0, section);
  slots[slotKey] = items;
  raw.slots = slots;
  return { contentJson: stringifyDocument(raw), id: section.id };
}

export function inheritedPageSlot(pageJson: string | undefined, templateJson: string, slotKey: string) {
  if (!pageJson || !templateJson || Object.hasOwn(slotsOf(readDocumentJson(pageJson)), slotKey)) return;
  const template = readDocumentJson(templateJson);
  const items = slotsOf(template)[slotKey];
  if (!Array.isArray(items)) return;
  return {
    items: items.filter((item): item is Record<string, unknown> =>
      isRecord(item) && typeof item.key === "string" && Boolean(item.key) && item.key !== "section"),
    hiddens: hiddenList(template),
  };
}

export function copyInheritedPageSlot(
  pageJson: string,
  slotKey: string,
  inherited: NonNullable<ReturnType<typeof inheritedPageSlot>>,
  allocateId: () => string,
) {
  const page = contentRecord(pageJson);
  page.slots = { ...slotsOf(page), [slotKey]: inherited.items.map((item) => isSection(item) ? item : { ...item, id: allocateId() }) };
  writeHiddens(page, [
    ...hiddenList(page).filter((item) => hiddenSlotKey(item) !== slotKey),
    ...inherited.hiddens.filter((item) => hiddenSlotKey(item) === slotKey),
  ]);
  return stringifyDocument(page);
}

export function normalizeNewPageSectionIds(
  pageJson: string,
  baselinePageJson: string | undefined,
  allocateId: () => string,
) {
  const page = contentRecord(pageJson);
  const slots = Object.entries(slotsOf(page));
  const baseline = baselinePageJson ? slotsOf(readDocumentJson(baselinePageJson)) : {};
  const savedIds = new Map(Object.entries(baseline).map(([slot, items]) => [
    slot, new Set(Array.isArray(items) ? items.flatMap((item) => isSection(item) ? [item.id] : []) : []),
  ] as const));
  const used = new Set(slots.flatMap(([slot, items]) => Array.isArray(items) ? items.flatMap((item) =>
    isSection(item) && sectionAnchor(item.id) && savedIds.get(slot)?.has(item.id) ? [item.id] : [],
  ) : []));
  const remapped = new Map<string, string>();
  const nextSlots = slots.map(([slot, items]) => [slot, Array.isArray(items) ? items.map((item) => {
    if (!isSection(item) || savedIds.get(slot)?.has(item.id)) return item;
    if (sectionAnchor(item.id) && !used.has(item.id)) {
      used.add(item.id);
      return item;
    }
    const id = allocateId();
    used.add(id);
    remapped.set(`${slot}:${item.id}`, `${slot}:${id}`);
    return { ...item, id };
  }) : items] as const);
  if (!remapped.size) return pageJson;
  page.slots = Object.fromEntries(nextSlots);
  writeHiddens(page, hiddenList(page).map((token) => remapped.get(token) ?? token));
  return stringifyDocument(page);
}

export function removeStoredSlotSections(contentJson: string, slotKey: string) {
  const raw = contentRecord(contentJson);
  const slots = { ...slotsOf(raw) };
  const items = slots[slotKey];
  if (items === undefined) return { contentJson };
  if (!Array.isArray(items)) throw new Error(t("Invalid slot: {slot}", { slot: slotKey }));
  const removedIds = items.flatMap((item) => isSection(item) ? [item.id] : []);
  const kept = items.filter((item) => !isSection(item));
  if (kept.length === items.length) return { contentJson };
  slots[slotKey] = kept;
  raw.slots = slots;
  removeSectionHiddens(raw, slotKey, removedIds);
  return { contentJson: stringifyDocument(raw) };
}

export function removeStoredSection(contentJson: string, slotKey: string, sectionId: string) {
  const raw = contentRecord(contentJson);
  const slots = { ...slotsOf(raw) };
  const items = slots[slotKey];
  if (!Array.isArray(items)) throw new Error(t("Invalid slot: {slot}", { slot: slotKey }));
  let found = false;
  const kept = items.filter((item) => {
    if (!isSection(item) || item.id !== sectionId) return true;
    found = true;
    return false;
  });
  if (!found) throw new Error(msg("Component is missing"));
  slots[slotKey] = kept;
  raw.slots = slots;
  removeSectionHiddens(raw, slotKey, [sectionId]);
  return { contentJson: stringifyDocument(raw) };
}

export function reorderStoredSlot(contentJson: string, slotKey: string, ids: readonly string[], movable?: ReadonlySet<string>) {
  const raw = contentRecord(contentJson);
  const slots = { ...slotsOf(raw) };
  const items = slots[slotKey];
  if (!Array.isArray(items)) throw new Error(t("Invalid slot: {slot}", { slot: slotKey }));
  const sortable = movable ? items.filter((item) => isSection(item) && movable.has(item.id)) : items;
  const sections = new Map(sortable.flatMap((item) => isSection(item) ? [[item.id, item] as const] : []));
  if (ids.length !== sortable.length || new Set(ids).size !== ids.length ||
    ids.some((id) => !sections.has(id))) throw new Error(msg("Component order is invalid"));
  let index = 0;
  slots[slotKey] = movable
    ? items.map((item) => isSection(item) && movable.has(item.id) ? sections.get(ids[index++]!) : item)
    : ids.map((id) => sections.get(id));
  raw.slots = slots;
  return { contentJson: stringifyDocument(raw) };
}

export function replaceScopeSlots(baseJson: string, draftJson: string, slotKeys: readonly string[]) {
  const base = contentRecord(baseJson);
  const draftSlots = slotsOf(readDocumentJson(draftJson));
  const slots = { ...slotsOf(base) };
  const nextSlots: Record<string, unknown> = {};
  for (const key of slotKeys) {
    const items = draftSlots[key];
    if (items !== undefined && !Array.isArray(items)) throw new Error(t("Invalid slot: {slot}", { slot: key }));
    nextSlots[key] = items === undefined ? [] : items;
  }
  base.slots = { ...slots, ...nextSlots };
  return stringifyDocument(base);
}

export function storedSlotFingerprint(contentJson: string, slotKeys: readonly string[]) {
  const slots = slotsOf(readDocumentJson(contentJson));
  return JSON.stringify(slotKeys.map((key) => {
    const items = slots[key];
    if (items === undefined) return [];
    if (!Array.isArray(items)) throw new Error(t("Invalid slot: {slot}", { slot: key }));
    return items;
  }));
}

const alphabet = "abcdefghijklmnopqrstuvwxyz";
const sectionIdInitials = { layout: "abcdefgh", template: "ijklmnopq", page: "rstuvwxyz" } as const;

export function sectionAnchor(id: string) {
  return /^[a-z]{3}$/.test(id) ? id : "";
}

export function pageSectionIdAllocator(
  scope: SlotDefinition["scope"],
  documents: { layoutJson: string; templateJson: string; pageJson?: string },
  copiedIds: readonly string[] = [],
) {
  const used = new Set(copiedIds);
  for (const content of [documents.layoutJson, documents.templateJson, documents.pageJson]) {
    if (!content) continue;
    for (const entries of Object.values(slotsOf(readDocumentJson(content)))) {
      if (!Array.isArray(entries)) continue;
      for (const section of entries) {
        if (!isSection(section)) continue;
        used.add(section.id);
        const anchor = record(section.settings).blockId;
        if (typeof anchor === "string") used.add(anchor.trim());
      }
    }
  }
  const initials = sectionIdInitials[scope];
  const suffixCount = alphabet.length ** 2;
  const capacity = initials.length * suffixCount;
  return () => {
    const start = Math.floor(Math.random() * capacity);
    for (let offset = 0; offset < capacity; offset += 1) {
      const index = (start + offset) % capacity;
      const id = initials.charAt(Math.floor(index / suffixCount))
        + alphabet.charAt(Math.floor(index / alphabet.length) % alphabet.length)
        + alphabet.charAt(index % alphabet.length);
      if (used.has(id)) continue;
      used.add(id);
      return id;
    }
    throw new Error(t("Unable to add component"));
  };
}

const emptyHiddens = new Set<string>();

export function readStoredHiddens(contentJson: string): ReadonlySet<string> {
  if (!contentJson) return emptyHiddens;
  try {
    return hiddenSet(hiddenList(readDocumentJson(contentJson)));
  } catch {
    return emptyHiddens;
  }
}

let hiddenSignature: { page: string; layout: string; template: string; pageText: string; text: string } | undefined;

export function storedHiddenSignature(layoutJson: string | undefined, templateJson: string | undefined, pageJson: string | undefined, slots?: readonly SlotDefinition[]) {
  const page = pageJson ? "1" : "0";
  const layout = hiddenText(layoutJson);
  const template = hiddenText(templateJson);
  const pageText = slots ? [...effectivePageHiddens(pageJson, templateJson, slots)].join("\n") : hiddenText(pageJson);
  if (hiddenSignature && hiddenSignature.page === page && hiddenSignature.layout === layout && hiddenSignature.template === template && hiddenSignature.pageText === pageText) {
    return hiddenSignature.text;
  }
  const text = `${page}\0${layout}\0${template}\0${pageText}`;
  hiddenSignature = { page, layout, template, pageText, text };
  return text;
}

export function effectivePageHiddens(pageJson: string | undefined, templateJson: string | undefined, slots: readonly SlotDefinition[]) {
  if (!pageJson) return emptyHiddens;
  const page = readStoredHiddens(pageJson);
  const template = readStoredHiddens(templateJson ?? "");
  if ((!page.size && !template.size) || !templateJson) return page;
  const pageSlots = slotsOf(readDocumentJson(pageJson));
  const templateSlots = slotsOf(readDocumentJson(templateJson));
  const inherited = new Set(slots.flatMap(({ key, scope }) =>
    scope === "page" && !Object.hasOwn(pageSlots, key) && Array.isArray(templateSlots[key]) ? [key] : []));
  if (!inherited.size) return page;
  return new Set([
    ...[...page].filter((item) => !inherited.has(hiddenSlotKey(item))),
    ...[...template].filter((item) => inherited.has(hiddenSlotKey(item))),
  ]);
}

function hiddenSlotKey(token: string) {
  const separator = token.indexOf(":");
  return separator < 0 ? token : token.slice(0, separator);
}

const hiddenTexts = new WeakMap<object, string>();
const noHiddenItems: readonly string[] = [];

function hiddenText(contentJson: string | undefined) {
  if (!contentJson) return "";
  try {
    const list = hiddenList(readDocumentJson(contentJson));
    if (list.length === 0) return "";
    const cached = hiddenTexts.get(list);
    if (cached !== undefined) return cached;
    const text = list.join("\n");
    hiddenTexts.set(list, text);
    return text;
  } catch {
    return "";
  }
}

export function toggleStoredHidden(contentJson: string, token: string) {
  const raw = contentRecord(contentJson);
  const current = hiddenList(raw);
  const slot = token.indexOf(":") > 0 ? token.slice(0, token.indexOf(":")) : "";
  if (slot && current.includes(slot)) return contentJson;
  const hiding = !current.includes(token);
  const prefix = slot ? "" : `${token}:`;
  const next = hiding
    ? [...current.filter((item) => !prefix || !item.startsWith(prefix)), token]
    : current.filter((item) => item !== token);
  writeHiddens(raw, next);
  return stringifyDocument(raw);
}

export function sectionKey(scope: string, slot: string, id: string) {
  return `${scope}:${slot}:${id}`;
}

export function readStoredSection(contentJson: string, slotKey: string, sectionId: string) {
  const items = slotsOf(readDocumentJson(contentJson))[slotKey];
  if (items === undefined) return undefined;
  if (!Array.isArray(items)) throw new Error(t("Invalid slot: {slot}", { slot: slotKey }));
  return items.find((item) => isSection(item) && item.id === sectionId);
}

export function replaceStoredSection(contentJson: string, slotKey: string, sectionId: string, section: Record<string, unknown>) {
  if (section.id !== sectionId) throw new Error(msg("Component is missing"));
  const raw = contentRecord(contentJson);
  const slots = { ...slotsOf(raw) };
  const items = slots[slotKey];
  if (!Array.isArray(items)) throw new Error(t("Invalid slot: {slot}", { slot: slotKey }));
  const index = items.findIndex((item) => isSection(item) && item.id === sectionId);
  if (index < 0) throw new Error(msg("Component is missing"));
  const previous = record(items[index]);
  const legacyAnchor = record(previous.settings).blockId;
  const settings = record(section.settings);
  const nextItems = items.slice();
  nextItems[index] = typeof legacyAnchor === "string" && legacyAnchor && !Object.hasOwn(settings, "blockId")
    ? { ...section, settings: { ...settings, blockId: legacyAnchor } }
    : section;
  slots[slotKey] = nextItems;
  raw.slots = slots;
  return stringifyDocument(raw);
}

function placedIndex(items: readonly unknown[], afterId?: string, beforeId?: string) {
  const before = beforeId === undefined ? -1 : items.findIndex((item) => isSection(item) && item.id === beforeId);
  if (before >= 0) return before;
  const after = afterId === undefined ? -1 : items.findIndex((item) => isSection(item) && item.id === afterId);
  return after >= 0 ? after + 1 : items.length;
}

export function projectStoredSection(
  section: Record<string, unknown>,
  place: { scope: SlotDefinition["scope"]; slot: string; label: string },
  target?: DiySection,
): DiySection {
  return readSection(section, { key: place.slot, scope: place.scope, label: place.label, groups: [] }, place.label, target);
}

function readSection(value: unknown, slot: SlotDefinition, labels: ReadonlyMap<string, string> | string, target?: DiySection): DiySection {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(t("Invalid section in {slot}", { slot: slot.key }));
  const item = value as { id?: unknown; key?: unknown; settings?: unknown; settingBinds?: unknown; messages?: unknown };
  if (typeof item.id !== "string" || !item.id || typeof item.key !== "string" || !item.key) {
    throw new Error(t("Invalid section in {slot}", { slot: slot.key }));
  }
  const label = (typeof labels === "string" ? labels : labels.get(item.key)) || item.key;
  const values = record(item.settings);
  const binds = stringRecord(item.settingBinds);
  const messages = stringRecord(item.messages);
  if (target && target.id === item.id && target.key === item.key && target.label === label && target.scope === slot.scope && target.slot === slot.key) {
    target.values = values;
    target.messages = messages;
    if (hasOwnKey(binds)) target.settingBinds = binds;
    else delete target.settingBinds;
    return target;
  }
  return {
    id: item.id,
    key: item.key,
    label,
    scope: slot.scope,
    slot: slot.key,
    values,
    ...(hasOwnKey(binds) ? { settingBinds: binds } : {}),
    messages,
  };
}

export function sameStoredSlots(previousJson: string, nextJson: string) {
  if (previousJson === nextJson) return true;
  return sameJsonValue(storedSlots(previousJson), storedSlots(nextJson));
}

function storedSlots(contentJson: string) {
  const slots = readDocumentJson(contentJson).slots;
  return slots === undefined ? {} : slots;
}

const recordKeyCounts = new WeakMap<object, number>();

export function sameJsonValue(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
    for (let index = 0; index < left.length; index += 1) {
      if (!sameJsonValue(left[index], right[index])) return false;
    }
    return true;
  }
  if (!isRecord(left) || !isRecord(right)) return left === right;
  let count = 0;
  for (const key in left) {
    if (!Object.hasOwn(left, key)) continue;
    count += 1;
    if (!Object.hasOwn(right, key) || !sameJsonValue(left[key], right[key])) return false;
  }
  const same = count === countedKeys(right);
  if (same) recordKeyCounts.set(left, count);
  return same;
}

function countedKeys(record: object) {
  const cached = recordKeyCounts.get(record);
  if (cached !== undefined) return cached;
  let count = 0;
  for (const key in record) if (Object.hasOwn(record, key)) count += 1;
  recordKeyCounts.set(record, count);
  return count;
}

function removeSectionHiddens(raw: Record<string, unknown>, slotKey: string, removedIds: readonly string[]) {
  const current = hiddenList(raw);
  if (current.length === 0) return;
  const removed = new Set(removedIds.map((id) => `${slotKey}:${id}`));
  const next = current.filter((item) => !removed.has(item));
  if (next.length !== current.length) writeHiddens(raw, next);
}

function hiddenList(raw: Record<string, unknown>): readonly string[] {
  const value = raw.hiddens;
  if (!Array.isArray(value)) return noHiddenItems;
  for (let index = 0; index < value.length; index += 1) {
    const item = value[index];
    if (typeof item !== "string" || item.length === 0) {
      return value.filter((entry): entry is string => typeof entry === "string" && entry.length > 0);
    }
  }
  return value as string[];
}

function hiddenSet(items: readonly string[]) {
  return items.length ? new Set(items) : emptyHiddens;
}

function writeHiddens(raw: Record<string, unknown>, items: readonly string[]) {
  if (items.length) raw.hiddens = items;
  else delete raw.hiddens;
}

function contentRecord(contentJson: string): Record<string, unknown> {
  return { ...readDocumentJson(contentJson) };
}

function slotsOf(raw: Record<string, unknown>) {
  const slots = raw.slots ?? {};
  if (!isRecord(slots)) throw new Error(msg("Invalid content"));
  return slots;
}

function isSection(value: unknown): value is Record<string, unknown> & { id: string } {
  return isRecord(value) && typeof value.id === "string" && value.id.length > 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function record(value: unknown) {
  return isRecord(value) ? value : {};
}

const stringRecords = new WeakMap<object, Record<string, string>>();
const noStrings: Record<string, string> = {};

function stringRecord(value: unknown): Record<string, string> {
  if (!isRecord(value)) return noStrings;
  const cached = stringRecords.get(value);
  if (cached) return cached;
  for (const key in value) {
    if (!Object.hasOwn(value, key) || typeof value[key] === "string") continue;
    const next: Record<string, string> = {};
    for (const item in value) {
      if (!Object.hasOwn(value, item)) continue;
      const entry = value[item];
      if (typeof entry === "string") next[item] = entry;
    }
    stringRecords.set(value, next);
    return next;
  }
  const record = value as Record<string, string>;
  stringRecords.set(value, record);
  return record;
}

function hasOwnKey(value: Record<string, string>) {
  for (const key in value) if (Object.hasOwn(value, key)) return true;
  return false;
}
