import { themeCatalog } from "@platform/theme/catalog.ts";
import type { PagePayload, PublicRefs } from "@platform/theme/payload.ts";
import { setSectionRenderPayloads } from "@platform/theme/slots.ts";
import { combineRefs, defaultSection, demoSections } from "./catalog.ts";
import { mockConsent, type MockEntryQuery } from "./mock/index.ts";
import type { MockSection } from "./mock/payload.ts";
import { withSectionIds } from "./mock/section-ids.ts";

type SavedSections = Record<string, { key?: string; settings?: MockSection["setting"]; messages?: MockSection["messages"] }>;

const snapshots = import.meta.glob<SavedSections>(
  "@demo-mocks/data/home-sections.json", { eager: true, import: "default" },
);
const saved = Object.values(snapshots)[0];
type HomeEntry = {
  id: string;
  moduleId: string;
  parentEntryId?: string;
  fields: Record<string, unknown>;
};
const entrySnapshots = import.meta.glob<Record<string, HomeEntry[]>>(
  "@demo-mocks/data/home-entries.json", { eager: true, import: "default" },
);
const entries = Object.values(entrySnapshots)[0];
const refSnapshots = import.meta.glob<PublicRefs>(
  "@demo-mocks/data/home-refs.json", { eager: true, import: "default" },
);
const refs = Object.values(refSnapshots)[0];
const listModules = new Map([
  ["list1", "product"], ["list2", "article"], ["list3", "catalog"], ["list4", "article"],
]);
const entryModules = new Map([
  ["catalog1", "catalog"], ["category1", "product-cate"], ["category2", "product-cate"], ["sidebar2", "article"],
]);
const commentSnapshots = import.meta.glob<NonNullable<MockSection["setting"]>["blocks"]>(
  "@demo-mocks/data/home-comments.json", { eager: true, import: "default" },
);
const exampleComments = Object.values(commentSnapshots)[0];

export function queryHomeEntries(query: MockEntryQuery) {
  if (!entries) return undefined;

  const moduleEntries = Object.hasOwn(entries, query.moduleId) ? entries[query.moduleId] : undefined;
  let items = moduleEntries ?? Object.values(entries).find(rows => rows[0]?.moduleId === query.moduleId) ?? [];
  if (query.listIds) items = items.filter(item => query.listIds?.includes(item.id));
  for (const { field, operator, value } of query.filters ?? []) {
    if (field !== "id" && field !== "parentEntryId") continue;
    if (operator === "eq") items = items.filter(item => item[field] === value);
    if (operator === "in" && Array.isArray(value)) items = items.filter(item => value.includes(item[field]));
  }
  if (query.keyword) {
    const keyword = query.keyword.toLocaleLowerCase();
    items = items.filter(({ fields }) =>
      [fields.title, fields.description].some(value =>
        typeof value === "string" && value.toLocaleLowerCase().includes(keyword)));
  }
  const size = query.pageSize ?? 20;
  const start = ((query.page ?? 1) - 1) * size;
  return { items: items.slice(start, start + size), total: query.includeTotal === false ? 0 : items.length };
}

export function withHomeSections(payload: PagePayload, locals: object): PagePayload {
  if (!saved) return payload;

  const layoutSlots = themeCatalog.layout.slots;
  const layout: Record<string, MockSection[]> = {};
  const body: MockSection[] = [];
  const definitions = new Map(demoSections.map(section => [section.key, section]));
  const savedKeys = new Set(Object.entries(saved).map(([id, section]) => section.key ?? id));
  const ids = [...Object.keys(saved), ...[...definitions.keys()].filter(key => !savedKeys.has(key))];

  for (const id of ids) {
    const settings = Object.hasOwn(saved, id) ? saved[id] : undefined;
    const key = settings?.key ?? id;
    const definition = definitions.get(key);
    if (!definition) continue;
    const stored = settings?.settings;
    const list = listModules.has(key);
    const emptyReviews = Array.isArray(stored?.blocks) && stored.blocks.length === 0;
    const setting = list ? { ...stored, model: "ModuleNode", list: "module" }
      : emptyReviews && key === "card16" ? { ...stored, blocks: defaultSection(key).setting?.blocks }
      : emptyReviews && key === "comment1" && exampleComments ? { ...stored, blocks: exampleComments }
      : stored;
    const section = defaultSection(key, {
      key,
      name: "sqlite",
      label: definition.label,
      setting,
      messages: settings?.messages,
    });
    const slot = layoutSlots.find(slot =>
      definition.groups.some(group => slot.groups.includes(group)));
    if (slot) (layout[slot.key] ??= []).push(section);
    else body.push(section);
  }

  const slots = withSectionIds(layout, "layout");
  const hiddenChat = slots.layers?.find(section => section.key === "chat")?.id;
  const pageSlots = withSectionIds({ "page.main": body }, "page");
  const shown: PagePayload = {
    ...payload,
    refs: combineRefs(payload.refs, refs),
    theme: {
      ...payload.theme,
      slots,
      ...(hiddenChat && { hiddens: [...(payload.theme.hiddens ?? []), `layers:${hiddenChat}`] }),
    },
    page: { ...payload.page, slots: pageSlots },
    ...(definitions.has("consent") && {
      consent: mockConsent({ maxAgeDays: 180 }),
      consentVisit: { mode: "opt-in", analytics: "required", prompt: true },
    }),
  };
  const contexts = new Map<string, PagePayload>();
  for (const section of pageSlots["page.main"] ?? []) {
    if (!section.id) continue;
    const listKey = listModules.get(section.key);
    const moduleKey = listKey ?? entryModules.get(section.key);
    if (!moduleKey) continue;
    const module = shown.modules.find(item => item.key === moduleKey);
    const rows = entries?.[moduleKey] ?? [];
    const entry = rows[section.key === "sidebar2" ? 2 : 0];
    if (!module || !entry) continue;
    contexts.set(section.id, listKey
      ? { ...shown, childList: { moduleId: module.id, moduleKey, ids: rows.map(row => row.id) } }
      : { ...shown, module: { ...module, fields: {} }, entry });
  }
  setSectionRenderPayloads(locals, contexts);
  return shown;
}
