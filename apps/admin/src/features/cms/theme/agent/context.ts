import { z } from "zod";
import { definePageAction, type PageAgent, type PageActionResult } from "@admin/common/agent/runtime";
import type { AssistantJsonObject } from "@admin/api/modules/ai";

const selectable = ["modules", "pages", "templates", "sections", "viewports", "surfaces"] as const;
const resources = [...selectable, "layout", "slots", "sectionTypes", "canvasBlocks"] as const;
export const editorAgentPanels = ["layout", "template", "module", "page", "page-locale", "page-switch", "publish"] as const;
export type EditorAgentPanel = (typeof editorAgentPanels)[number];
export type EditorAgentResource = (typeof resources)[number];
export type EditorAgentItem = {
  id: string;
  label: string;
  detail?: string;
  scope?: string;
  agentDescription?: string;
  rendersLayoutSlots?: boolean;
};

export type ThemeEditorAgentState = {
  context: AssistantJsonObject;
  catalog: Partial<Record<EditorAgentResource, readonly EditorAgentItem[]>>;
  sectionTypesForSlot?: (slotId: string) => readonly EditorAgentItem[] | undefined;
  selectableKinds: readonly (typeof selectable)[number][];
  select: (kind: (typeof selectable)[number], id: string) => boolean;
  panels: readonly EditorAgentPanel[];
  openPanel: (panel: EditorAgentPanel) => boolean;
  formDraftUnsaved?: boolean;
  draftRevision?: string;
  addSection: (slotId: string, sectionKey: string, revision: string) => PageActionResult;
};

const resourceId = z.string().min(1).max(256);
const agentDescriptionLimit = 320;

export function agent(state: ThemeEditorAgentState): PageAgent {
  const actions: Record<string, PageAgent["actions"][string]> = {
    listItems: definePageAction({
      readOnly: true,
      description: "List theme editor objects. Search layout, templates, and sectionTypes by label and agentDescription. Templates show whether shared layout slots are enabled. Omit slotId to browse sectionTypes before the draft loads, or supply it to filter by a slot in the current draft. Pages belong to the current module and canvas blocks to the current board.",
      input: z.strictObject({
        kind: z.enum(resources),
        slotId: resourceId.optional(),
        query: z.string().trim().max(160).default(""),
        offset: z.number().int().min(0).default(0),
        limit: z.number().int().min(1).max(20).default(12),
      }).refine(({ kind, slotId }) => slotId === undefined || kind === "sectionTypes"),
      run: ({ kind, slotId, query, offset, limit }) => {
        const source = slotId ? state.sectionTypesForSlot?.(slotId) : state.catalog[kind];
        if (!source) return { status: "unavailable" };
        const needle = query.toLowerCase();
        const descriptionSearch = kind === "layout" || kind === "templates" || kind === "sectionTypes";
        const keywords = descriptionSearch ? needle.split(/[\s,\uff0c]+/u).filter(Boolean) : [];
        const terms = keywords.length ? keywords : [needle];
        const rows = needle ? source.filter((item) => {
          const fields = [item.id, item.label, item.detail, item.scope, item.agentDescription?.slice(0, agentDescriptionLimit)]
            .map((value) => value?.toLowerCase());
          return terms.every((term) => fields.some((field) => field?.includes(term)));
        }) : source;
        return {
          status: "ok",
          output: {
            kind,
            total: rows.length,
            nextOffset: offset + limit < rows.length ? offset + limit : null,
            items: rows.slice(offset, offset + limit).map(({ id, label, detail, scope, agentDescription, rendersLayoutSlots }) => ({
              id, label: label.slice(0, 160), detail: detail?.slice(0, 256) ?? null, scope: scope ?? null,
              ...(agentDescription ? { agentDescription: agentDescription.slice(0, agentDescriptionLimit) } : {}),
              ...(rendersLayoutSlots === undefined ? {} : { rendersLayoutSlots }),
            })),
          },
        };
      },
    }),
  };
  const available = state.selectableKinds.filter((kind) => state.catalog[kind]?.length);
  if (available.length) actions.selectItem = definePageAction({
    interfaceOnly: true,
    description: "Select an available module, page, template, section, preview viewport, or editor surface. Switching between editor and canvas keeps the canvas board. Read the new context after a selection.",
    input: z.strictObject({ kind: z.enum(selectable), id: resourceId }),
    run: ({ kind, id }): PageActionResult => {
      if (kind !== "viewports" && state.formDraftUnsaved) return { status: "unavailable", output: { reason: "unsaved_form_draft" } };
      return available.includes(kind) && state.catalog[kind]?.some((item) => item.id === id) && state.select(kind, id)
        ? { status: "ok", output: { kind, requestedId: id } }
        : { status: "unavailable" };
    },
  });
  if (state.panels.length) actions.openPanel = definePageAction({
    interfaceOnly: true,
    description: "Open an available editor properties panel without saving or publishing. Rediscover its registered controls afterward.",
    input: z.strictObject({ panel: z.enum(editorAgentPanels) }),
    run: ({ panel }): PageActionResult => {
      if (state.formDraftUnsaved) return { status: "unavailable", output: { reason: "unsaved_form_draft" } };
      return state.panels.includes(panel) && state.openPanel(panel)
        ? { status: "ok", output: { panel } }
        : { status: "unavailable" };
    },
  });
  if (state.draftRevision && state.catalog.slots?.length && state.catalog.sectionTypes?.length) actions.addSection = definePageAction({
    description: "Insert an allowed section into a slot in the current editor draft. Use the latest draftRevision and listItems IDs. The change stays in the draft for review.",
    input: z.strictObject({ slotId: resourceId, sectionKey: resourceId, draftRevision: z.string().min(1).max(80) }),
    run: ({ slotId, sectionKey, draftRevision }) => {
      if (state.formDraftUnsaved) return { status: "unavailable", output: { reason: "unsaved_form_draft" } };
      if (draftRevision !== state.draftRevision) return { status: "unavailable", output: { reason: "draft_changed" } };
      if (!state.catalog.slots?.some((item) => item.id === slotId) || !state.catalog.sectionTypes?.some((item) => item.id === sectionKey)) {
        return { status: "unavailable" };
      }
      return state.addSection(slotId, sectionKey, draftRevision);
    },
  });
  return { context: state.context, actions };
}
