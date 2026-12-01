import { z } from "zod";
import { definePageAction, type PageActionResult, type PageAgent } from "@admin/common/agent/runtime";
import type { CmsEntry } from "@admin/api/modules/cms-entry";
import type { CmsModule } from "@admin/api/modules/cms-module";
import { cmsModuleKindHasPages } from "../../contract/module-kind";

type EntrySummary = Readonly<{
  id: string;
  title?: string | null;
  status: CmsEntry["status"];
  page: Pick<NonNullable<CmsEntry["page"]>, "status" | "fullPath"> | null;
}>;

export type EntryPageState = Readonly<{
  module: Pick<CmsModule, "id" | "key" | "name" | "type" | "status" | "visibility">;
  selectedEntries: readonly EntrySummary[];
  selectionVersion: string;
  editingEntry?: EntrySummary;
  editorOpen: boolean;
  batchOpen: boolean;
  busy: boolean;
  canUpdate: boolean;
  canCreate: boolean;
  readStoredEntry: (entryId: string, signal: AbortSignal) => Promise<CmsEntry | undefined>;
  openCreate: () => boolean;
  openEditor: (entryId: string, signal: AbortSignal) => Promise<PageActionResult>;
  openBatchUpdate: () => boolean;
}>;

const entryInput = z.strictObject({
  entryId: z.string().trim().min(1).max(256).describe("ID of the CMS entry in the current site and module."),
});
const openBatchUpdateInput = z.strictObject({
  selectionVersion: z.uuid().describe("Use the selection version from the latest page context."),
});

export function agent(state: EntryPageState): PageAgent {
  const selectedEntries = state.selectedEntries.slice(0, 20);
  const editingEntryId = state.editingEntry?.id;
  const selection = { entryIds: selectedEntries.map(({ id }) => id), selectedCount: state.selectedEntries.length, editingEntryId };
  const actions: Record<string, PageAgent["actions"][string]> = {
    readStoredEntry: definePageAction({
      readOnly: true,
      description: "Read the persisted display title, status, and public page metadata of an entry in this module. Use the ID from a save receipt, selection, or the open editor. This reads the stored entry rather than the form draft.",
      input: entryInput,
      run: async ({ entryId }, signal) => {
        const entry = await state.readStoredEntry(entryId, signal);
        return entry
          ? { status: "ok", output: entrySummary({ ...entry, title: entry.display }) }
          : { status: "unavailable" };
      },
    }),
  };
  if (state.canCreate && !state.busy) actions.openCreate = definePageAction({
    interfaceOnly: true,
    description: "Open the create-entry editor in the current module without saving.",
    input: z.strictObject({}),
    run: () => state.openCreate() ? { status: "ok", output: { panel: "create-entry" } } : { status: "unavailable" },
  });
  if (state.canUpdate && !state.busy) {
    actions.openEditor = definePageAction({
      interfaceOnly: true,
      description: "Open the editor for a CMS entry in the current module. This opens the panel without saving changes.",
      input: entryInput,
      run: ({ entryId }, signal) => state.openEditor(entryId, signal),
    });
    if (selection.selectedCount) {
      actions.openBatchUpdate = definePageAction({
        interfaceOnly: true,
        description: "Open the batch update panel for the current selection. The panel opens for review and does not change the entries.",
        input: openBatchUpdateInput,
        run: ({ selectionVersion }): PageActionResult => {
          if (selectionVersion !== state.selectionVersion || !state.openBatchUpdate()) {
            return { status: "unavailable", output: { reason: "Read the current selection and available actions again." } };
          }
          return { status: "ok", output: { panel: "batch-update", total: selection.selectedCount } };
        },
      });
    }
  }

  return {
    selection,
    context: {
      module: { ...state.module, hasOwnPages: cmsModuleKindHasPages(state.module.type) },
      selection: {
        resource: "cms.entry", ids: selection.entryIds, total: selection.selectedCount, version: state.selectionVersion,
        entries: selectedEntries.map(entrySummary),
        truncated: selectedEntries.length < selection.selectedCount,
      },
      editingEntry: state.editingEntry ? entrySummary(state.editingEntry) : null,
      operation: state.batchOpen
        ? { kind: "batch-update", phase: "configuring" }
        : state.editorOpen
          ? { kind: editingEntryId ? "edit" : "create", phase: "configuring", targetId: editingEntryId ?? null }
          : null,
      busy: state.busy,
    },
    actions,
  };
}

function entrySummary({ id, title, status, page }: EntrySummary) {
  return {
    id,
    title: title?.slice(0, 180) || null,
    titleTruncated: (title?.length ?? 0) > 180,
    status,
    page: page ? { status: page.status, fullPath: page.fullPath } : null,
  };
}
