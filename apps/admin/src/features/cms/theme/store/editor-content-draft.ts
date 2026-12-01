import { themeDocumentScopes, type ThemeDocumentScope } from "../../contract/theme-scope.ts";
import { omitStoredParagraphValues } from "../../contract/setting-content.ts";
import { create } from "zustand";
import type { DiySection } from "../components/types";
import type { CopiedSection } from "../data/section-clipboard";
import { draftLocaleMatches, retainedDraftDocuments } from "../editor/lifecycle";
import { canPlaceSection, messageRecord, readDefaults, sectionsAcceptedBySlot, type SectionDefinition, type SlotDefinition } from "../data/settings";
import {
  appendStoredSections,
  copyInheritedPageSlot,
  inheritedPageSlot,
  insertStoredSection,
  projectStoredSection,
  readStoredSection,
  readStoredSlotSections,
  removeStoredSection,
  removeStoredSlotSections,
  reorderStoredSlot,
  replaceStoredSection,
  sameStoredSlots,
  pageSectionIdAllocator,
  sectionKey,
  toggleStoredHidden,
} from "../data/slot-navigation";
import { msg } from "@admin/common/i18n";

type ContentScope = ThemeDocumentScope;

type DraftInput = {
  catalog: SectionDefinition[];
  identity: string;
  labels: ReadonlyMap<string, string>;
  layoutJson: string;
  pageEntryId?: string;
  pageId?: string;
  pageJson?: string;
  pageLocale?: string;
  pageRevision?: number;
  slots: SlotDefinition[];
  templateJson: string;
};

type DraftDocuments = { layoutJson: string; templateJson: string; pageJson?: string };
type DraftHistory = { undo: DraftDocuments[]; redo: DraftDocuments[] };

const emptyHistory: DraftHistory = { undo: [], redo: [] };
const historyLimit = 50;

type EditorContentDraft = {
  catalog: SectionDefinition[];
  identity?: string;
  labels: Record<string, string>;
  layoutJson: string;
  pageEntryId?: string;
  pageId?: string;
  pageJson?: string;
  pageLocale?: string;
  pageRevision?: number;
  sections: DiySection[];
  slots: SlotDefinition[];
  status: "idle" | "ready";
  templateJson: string;
  baseline: Partial<Record<ContentScope, string>>;
  history: DraftHistory;
  restoreEdit: (direction: keyof DraftHistory) => boolean;
  canvasPreviewSections: Record<string, { id: string; key: string; setting: Record<string, unknown>; settingBinds?: Record<string, string>; messages: Record<string, string> }>;
  setCanvasPreviewSection: (section: { id: string; key: string; setting: Record<string, unknown>; settingBinds?: Record<string, string>; messages: Record<string, string> }) => void;
  markSaved: (saved: Partial<Record<ContentScope, string>>) => void;
  addSection: (input: { definition: SectionDefinition; selectedSectionId: string | null; slot: SlotDefinition }) => string;
  applyDocument: (scope: ContentScope, contentJson: string, slotsUnchanged?: boolean, recordHistory?: boolean) => void;
  sectionCount: (slot: SlotDefinition) => number;
  document: (scope: ContentScope) => string;
  storedSection: (scope: ContentScope, slotKey: string, id: string) => Record<string, unknown> | undefined;
  dirty: () => boolean;
  discardPageEdits: () => void;
  pasteSection: (source: CopiedSection, slotKey: string) => string | null;
  pasteSections: (sources: readonly CopiedSection[], slotKey: string, scope?: ContentScope) => { selectedId: string; inserted: number } | null;
  pending: () => Partial<Record<ContentScope, string>>;
  removeSection: (sectionId: string, selectedSectionId: string | null) => string | null;
  removeSlotSections: (slotKey: string, selectedSectionId: string | null) => string | null;
  reorderSections: (scope: ContentScope, slotKey: string, ids: readonly string[], selectedSectionId: string | null) => string | null;
  replaceDocuments: (input: DraftInput) => void;
  toggleHidden: (scope: ContentScope, token: string) => void;
  updateSection: (sectionId: string, section: Record<string, unknown>) => void;
};

const emptyBaseline = {};

export const useEditorContentDraft = create<EditorContentDraft>((set, get) => ({
  catalog: [],
  labels: {},
  layoutJson: "",
  sections: [],
  slots: [],
  status: "idle",
  templateJson: "",
  baseline: emptyBaseline,
  history: emptyHistory,
  restoreEdit: (direction) => {
    const state = get();
    const entries = state.history[direction];
    const documents = entries.at(-1);
    if (state.status !== "ready" || !documents) return false;
    const next = { ...state, ...documents };
    const rest = entries.slice(0, -1);
    const current = draftDocuments(state);
    const history = direction === "undo"
      ? { undo: rest, redo: [...state.history.redo, current] }
      : { undo: [...state.history.undo, current], redo: rest };
    set({ ...documents, sections: deriveSections(next), history });
    return true;
  },
  canvasPreviewSections: {},
  setCanvasPreviewSection: (section) => set((state) => ({ canvasPreviewSections: { ...state.canvasPreviewSections, [section.key]: section } })),
  markSaved: (saved) => set((state) => ({ baseline: { ...state.baseline, ...saved } })),
  applyDocument: (scope, contentJson, slotsUnchanged = false, recordHistory = true) => {
    if (get().status !== "ready") throw new Error(msg("Page slots are still loading"));
    set((state) => applyDocuments(state, { [scope]: contentJson }, slotsUnchanged ? scope : undefined, recordHistory));
  },
  sectionCount: (slot) => {
    const state = get();
    const inherited = slot.scope === "page" ? inheritedPageSlot(state.pageJson, state.templateJson, slot.key) : undefined;
    return inherited?.items.length ?? state.sections.filter((section) => section.scope === slot.scope && section.slot === slot.key).length;
  },
  addSection: ({ definition, selectedSectionId, slot }) => {
    const state = get();
    if (state.status !== "ready") throw new Error(msg("Page slots are still loading"));
    const count = state.sectionCount(slot);
    if (!canPlaceSection(definition, slot, count)) throw new Error(msg("This slot cannot take another component"));
    const allocateId = pageSectionIdAllocator(slot.scope, state);
    const section = {
      id: allocateId(),
      key: definition.key,
      settings: withoutBlockId(readDefaults(definition.settings)),
      settingBinds: withoutBlockId(definition.settingBinds ?? {}),
      messages: withoutBlockId(messageRecord(definition.messages)),
    };
    const selected = state.sections.find((item) => sectionKey(item.scope, item.slot, item.id) === selectedSectionId && item.scope === slot.scope && item.slot === slot.key);
    const placed = insertStoredSection(documentForSlotMutation(state, slot.scope, slot.key, allocateId), slot.key, section, selected?.id);
    set((current) => applyDocuments(current, { [slot.scope]: placed.contentJson }));
    return sectionKey(slot.scope, slot.key, placed.id);
  },
  document: (scope) => {
    const state = get();
    const documents = {
      layout: () => state.layoutJson,
      template: () => state.templateJson,
      page: () => {
        if (!state.pageJson) throw new Error(msg("Select a page before editing a page component"));
        return state.pageJson;
      },
    } satisfies Record<ContentScope, () => string>;
    return documents[scope]();
  },
  storedSection: (scope, slotKey, id) => {
    const state = get();
    const document = state.document(scope);
    const inherited = scope === "page" ? inheritedPageSlot(document, state.templateJson, slotKey) : undefined;
    return inherited ? inherited.items.find((item) => item.id === id) : readStoredSection(document, slotKey, id);
  },
  discardPageEdits: () => {
    const state = get();
    const page = state.baseline.page;
    if (state.status !== "ready" || page === undefined || state.pageJson === page) return;
    set((current) => {
      const next = { ...current, pageJson: page };
      return { ...next, history: emptyHistory, sections: deriveSections(next) };
    });
  },
  dirty: () => {
    const state = get();
    if (state.status !== "ready") return false;
    const current = fingerprints(state);
    return themeDocumentScopes.some((scope) => current[scope] !== undefined && current[scope] !== state.baseline[scope]);
  },
  pasteSection: (source, slotKey) => get().pasteSections([source], slotKey)?.selectedId ?? null,
  pasteSections: (sources, slotKey, scope) => {
    const state = get();
    if (state.status !== "ready" || sources.length === 0) return null;
    const slot = state.slots.find((item) => item.key === slotKey && (scope === undefined || item.scope === scope));
    if (!slot) return null;
    const count = state.sectionCount(slot);
    const accepted = sectionsAcceptedBySlot(sources, slot, count, state.catalog);
    if (accepted.length === 0) return null;
    const allocateId = pageSectionIdAllocator(slot.scope, state, accepted.map((source) => source.id));
    const prepared = accepted.map((source) => {
      const settings = omitStoredParagraphValues(structuredClone(source.values ?? {})) as Record<string, unknown>;
      return {
        id: allocateId(),
        key: source.key,
        settings: withoutBlockId(settings),
        settingBinds: withoutBlockId(source.settingBinds ?? {}),
        messages: withoutBlockId(structuredClone(source.messages)),
      };
    });
    const document = documentForSlotMutation(state, slot.scope, slot.key, allocateId);
    const contentJson = appendStoredSections(document, slot.key, prepared);
    const last = prepared[prepared.length - 1]!;
    set((current) => applyDocuments(current, { [slot.scope]: contentJson }));
    return { selectedId: sectionKey(slot.scope, slot.key, last.id), inserted: prepared.length };
  },
  pending: () => {
    const state = get();
    if (state.status !== "ready") return {};
    const current = fingerprints(state);
    const pending: Partial<Record<ContentScope, string>> = {};
    if (current.layout !== state.baseline.layout) pending.layout = state.layoutJson;
    if (current.template !== state.baseline.template) pending.template = state.templateJson;
    if (current.page !== undefined && current.page !== state.baseline.page) pending.page = state.pageJson;
    return pending;
  },
  removeSlotSections: (slotKey, selectedSectionId) => {
    const state = get();
    if (state.status !== "ready") return selectedSectionId;
    const slot = state.slots.find((item) => item.key === slotKey);
    if (!slot) return selectedSectionId;
    const removed = state.sections.filter((section) => section.scope === slot.scope && section.slot === slot.key);
    if (state.sectionCount(slot) === 0) return selectedSectionId;
    const next = removeStoredSlotSections(documentForSlotMutation(state, slot.scope, slot.key), slot.key);
    const removedKeys = new Set(removed.map((section) => sectionKey(section.scope, section.slot, section.id)));
    const cleared = selectedSectionId && removedKeys.has(selectedSectionId) ? null : selectedSectionId;
    set((current) => applyDocuments(current, { [slot.scope]: next.contentJson }));
    return cleared;
  },
  removeSection: (sectionId, selectedSectionId) => {
    const state = get();
    const section = state.sections.find((item) => sectionKey(item.scope, item.slot, item.id) === sectionId);
    if (!section || state.status !== "ready") return selectedSectionId;
    const next = removeStoredSection(documentForSlotMutation(state, section.scope, section.slot), section.slot, section.id);
    set((current) => applyDocuments(current, { [section.scope]: next.contentJson }));
    return selectedSectionId === sectionId ? null : selectedSectionId;
  },
  reorderSections: (scope, slotKey, ids, selectedSectionId) => {
    const state = get();
    if (state.status !== "ready") return selectedSectionId;
    const document = state.document(scope);
    const source = documentForSlotMutation(state, scope, slotKey);
    const movable = source === document ? undefined : new Set(state.sections
      .filter((section) => section.scope === scope && section.slot === slotKey)
      .map((section) => section.id));
    const next = reorderStoredSlot(source, slotKey, ids, movable);
    set((current) => applyDocuments(current, { [scope]: next.contentJson }));
    return selectedSectionId;
  },
  toggleHidden: (scope, token) => {
    const state = get();
    if (state.status !== "ready" || !token) return;
    if (scope === "page" && !state.pageJson) return;
    const slotKey = token.split(":", 1)[0]!;
    const document = state.document(scope);
    const source = documentForSlotMutation(state, scope, slotKey);
    const contentJson = toggleStoredHidden(source, token);
    if (contentJson === source) return;
    set((current) => applyDocuments(current, { [scope]: contentJson }, source === document ? scope : undefined));
  },
  replaceDocuments: (input) => {
    const state = get();
    const retained = retainedDraftDocuments(state, input);
    const samePage = state.pageId !== undefined && state.pageId === input.pageId;
    const pageEntryId = input.pageEntryId ?? (samePage ? state.pageEntryId : undefined);
    const pageRevision = input.pageRevision ?? (samePage ? state.pageRevision : undefined);
    const next = {
      catalog: input.catalog,
      identity: input.identity,
      labels: Object.fromEntries(input.labels),
      layoutJson: retained.layoutJson,
      pageEntryId,
      pageId: input.pageId,
      pageJson: retained.pageJson,
      pageLocale: input.pageLocale ?? state.pageLocale ?? "",
      pageRevision,
      slots: input.slots,
      status: "ready" as const,
      templateJson: retained.templateJson,
    };
    set({
      ...next,
      sections: deriveSections(next),
      baseline: retained.baseline,
      history: state.identity === input.identity && draftLocaleMatches(state.pageLocale, next.pageLocale) &&
        sameDraftDocuments(state, next) ? state.history : emptyHistory,
      canvasPreviewSections: state.identity === input.identity ? state.canvasPreviewSections : {},
    });
  },
  updateSection: (sectionId, section) => {
    const state = get();
    const current = state.sections.find((item) => sectionKey(item.scope, item.slot, item.id) === sectionId);
    if (!current || state.status !== "ready" || section.id !== current.id) throw new Error(msg("Component is missing"));
    const source = documentForSlotMutation(state, current.scope, current.slot);
    const contentJson = replaceStoredSection(source, current.slot, current.id, section);
    if (source !== state.document(current.scope)) {
      set((draft) => applyDocuments(draft, { [current.scope]: contentJson }));
      return;
    }
    const nextSection = projectStoredSection(section, { scope: current.scope, slot: current.slot, label: current.label }, current);
    set({
      history: contentJson === state.document(current.scope) ? state.history : recordDraftEdit(state),
      ...(current.scope === "layout" ? { layoutJson: contentJson } : {}),
      ...(current.scope === "template" ? { templateJson: contentJson } : {}),
      ...(current.scope === "page" ? { pageJson: contentJson } : {}),
      ...(nextSection === current ? {} : { sections: state.sections.map((item) => sectionKey(item.scope, item.slot, item.id) === sectionId ? nextSection : item) }),
    });
  },
}));

function documentForSlotMutation(state: EditorContentDraft, scope: ContentScope, slotKey: string, allocateId?: () => string) {
  const json = state.document(scope);
  const inherited = scope === "page" ? inheritedPageSlot(json, state.templateJson, slotKey) : undefined;
  return inherited ? copyInheritedPageSlot(json, slotKey, inherited, allocateId ?? pageSectionIdAllocator(scope, state)) : json;
}

function withoutBlockId<T>(values: Record<string, T>) {
  const next = { ...values };
  delete next.blockId;
  return next;
}

function applyDocuments(state: EditorContentDraft, documents: Partial<Record<ContentScope, string>>, unchangedScope?: ContentScope, recordHistory = true) {
  const next = {
    ...state,
    ...(documents.layout === undefined ? {} : { layoutJson: documents.layout }),
    ...(documents.template === undefined ? {} : { templateJson: documents.template }),
    ...(documents.page === undefined ? {} : { pageJson: documents.page }),
  };
  if (recordHistory && !sameDraftDocuments(state, next)) next.history = recordDraftEdit(state);
  if (sectionsStay(state, documents, unchangedScope)) return next;
  return { ...next, sections: deriveSections(next) };
}

function draftDocuments(state: DraftDocuments): DraftDocuments {
  return { layoutJson: state.layoutJson, templateJson: state.templateJson, pageJson: state.pageJson };
}

function sameDraftDocuments(previous: DraftDocuments, next: DraftDocuments) {
  return previous.layoutJson === next.layoutJson && previous.templateJson === next.templateJson && previous.pageJson === next.pageJson;
}

function recordDraftEdit(state: EditorContentDraft): DraftHistory {
  return { undo: [...state.history.undo.slice(1 - historyLimit), draftDocuments(state)], redo: [] };
}

function sectionsStay(state: EditorContentDraft, documents: Partial<Record<ContentScope, string>>, unchangedScope?: ContentScope) {
  const current = {
    layout: state.layoutJson,
    template: state.templateJson,
    page: state.pageJson,
  } satisfies Record<ContentScope, string | undefined>;
  return themeDocumentScopes.every((scope) => {
    const nextJson = documents[scope];
    if (nextJson === undefined || scope === unchangedScope) return true;
    const previousJson = current[scope];
    if (previousJson === undefined) return false;
    return sameStoredSlots(previousJson, nextJson);
  });
}

let outlined: { sections: readonly Pick<DiySection, "id" | "key" | "label" | "scope" | "slot">[]; text: string } | undefined;

export function contentSectionOutline(sections: readonly Pick<DiySection, "id" | "key" | "label" | "scope" | "slot">[]) {
  if (outlined?.sections === sections) return outlined.text;
  const text = sections.map((section) => `${section.scope}\0${section.slot}\0${section.id}\0${section.key}\0${section.label}`).join("\n");
  outlined = { sections, text };
  return text;
}

function deriveSections(state: Pick<EditorContentDraft, "labels" | "layoutJson" | "pageJson" | "slots" | "templateJson">) {
  return readStoredSlotSections({
    labels: new Map(Object.entries(state.labels)),
    slots: state.slots,
    templateContentJson: state.templateJson,
    ...(state.layoutJson ? { themeContentJson: state.layoutJson } : {}),
    ...(state.pageJson === undefined ? {} : { pageContentJson: state.pageJson }),
  });
}

function fingerprints(state: Pick<EditorContentDraft, "layoutJson" | "pageJson" | "templateJson">) {
  return {
    layout: state.layoutJson,
    template: state.templateJson,
    ...(state.pageJson === undefined ? {} : { page: state.pageJson }),
  };
}
