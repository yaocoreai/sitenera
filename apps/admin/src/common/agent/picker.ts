import { createContext, useContext, useMemo, useRef } from "react";
import { z } from "zod";
import type { AssistantJsonObject } from "@admin/api/modules/ai";
import { useComponentAgent } from "./components.ts";
import { agentActionKeyLimit, agentActionKeys } from "./action-keys.ts";
import { takeAgentResultPage } from "./result-page.ts";
import { defineClosingPageAction, definePageAction, type PageActionResult, type PageAgent } from "./runtime.ts";

export type ResourcePickerKind = "moduleEntry" | "asset" | "link" | "editor" | "survey" | (string & {});
type FormControlPickerBinding = { kind: ResourcePickerKind; field: string | null };
export type ResourcePickerAdapter = Readonly<{
  kind: ResourcePickerKind;
  description?: string;
  entryPoint?: "field" | "editor";
  bind: (field: string | null) => FormControlPickerBinding;
}>;
export function defineResourcePickerAdapter(
  kind: ResourcePickerKind,
  description?: string,
  entryPoint: ResourcePickerAdapter["entryPoint"] = "field",
): ResourcePickerAdapter {
  return { kind, description, entryPoint, bind: (field) => ({ kind, field }) };
}
export const FormControlPickerContext = createContext<FormControlPickerBinding | null>(null);
export type PickerCandidate = { id: string; label: string; kind?: string; path?: string; remark?: string; requiresRegistration?: boolean };
export type PickerGuard = () => boolean;

const key = z.string().min(1).max(agentActionKeyLimit);
const revision = z.strictObject({ selectionRevision: z.uuid() });
const empty = z.strictObject({});
const unavailable = (reason: string): PageActionResult => ({ status: "unavailable", output: { reason } });

export type PickerState = {
  kind: ResourcePickerKind;
  target: AssistantJsonObject;
  scope: "page" | "picker";
  status: "ready" | "loading" | "error";
  multiple: boolean;
  maximum?: number;
  revision: string;
  candidates: readonly PickerCandidate[];
  selected: readonly PickerCandidate[];
  canApply?: boolean;
  allowEmpty?: boolean;
  current?: PickerGuard;
  setSelection: (ids: readonly string[]) => void;
  apply: () => boolean;
  readBackControl?: () => PageActionResult["readBackControl"];
  register?: (signal: AbortSignal) => Promise<PageActionResult>;
  cancel: () => void;
  canCancel?: boolean;
  pagination?: { page: number; totalPages: number; changePage: (page: number) => void; clearsSelection?: boolean };
  browse?: PageAgent["actions"] | (() => PageAgent["actions"]);
};

export function resourcePickerAgent(state: PickerState, keyScope: object = state): PageAgent {
  const { reference, resolve } = agentActionKeys(keyScope, "@picker:", [...state.candidates, ...state.selected].map(({ id }) => id));
  const publicCandidate = ({ path, remark, ...item }: PickerCandidate) => ({
    ...item, id: reference(item.id), label: item.label.slice(0, 180),
    ...(path ? { path: path.slice(0, 1024) } : {}),
    ...(remark ? { remark: remark.slice(0, 180) } : {}),
  });
  function list(items: readonly PickerCandidate[], offset: number) {
    const page = takeAgentResultPage(items.slice(offset, offset + 30).map(publicCandidate), 0, 30, 20_000).items;
    const end = offset + page.length;
    return { items: page, nextOffset: end < items.length ? end : null };
  }
  function selectionPreview() {
    const { items } = takeAgentResultPage(state.selected.slice(0, 10).map(publicCandidate), 0, 10, 5_000);
    return { selected: items, ...(items.length < state.selected.length ? { selectedPreviewTruncated: true } : {}) };
  }
  const context = {
    resourceKind: state.kind, target: state.target, selectionScope: state.scope,
    multiple: state.multiple, maximum: Number.isFinite(state.maximum) ? state.maximum! : null,
    status: state.status, selectionRevision: state.revision, selectedCount: state.selected.length,
    ...(state.pagination ? { page: state.pagination.page, totalPages: state.pagination.totalPages } : {}),
  };
  const actions: Record<string, PageAgent["actions"][string]> = {
    inspect: definePageAction({
      readOnly: true,
      description: "Read the active resource picker, selection scope and selected items.",
      input: z.strictObject({ offset: z.number().int().min(0).optional() }),
      run: ({ offset = 0 }) => {
        const { items: selected, nextOffset } = list(state.selected, offset);
        return { status: "ok", output: { ...context, selected, nextOffset } };
      },
    }),
    listCandidates: definePageAction({
      readOnly: true,
      description: "List eligible resources in the current picker view. Browse to another page or scope for more.",
      input: z.strictObject({ offset: z.number().int().min(0).optional() }),
      run: ({ offset = 0 }) => {
        if (state.status !== "ready") return unavailable("picker_" + state.status);
        const { items: candidates, nextOffset } = list(state.candidates, offset);
        return { status: "ok", output: { selectionRevision: state.revision, candidates, nextOffset } };
      },
    }),
    ...(state.canCancel !== false ? { cancel: defineClosingPageAction({
      description: "Close this picker without applying its selection.",
      input: empty,
      run: () => { state.cancel(); return { status: "ok" }; },
    }) } : {}),
    ...(typeof state.browse === "function" ? state.browse() : state.browse),
  };
  const pagination = state.pagination;
  if (pagination) actions.goToPage = definePageAction({
    interfaceOnly: true,
    description: pagination.clearsSelection
      ? "Browse another page in this resource picker. Changing pages clears the current selection."
      : "Browse another page in this resource picker.",
    input: z.strictObject({ page: z.number().int().min(1) }),
    run: ({ page }) => {
      if (state.current?.() === false || page > pagination.totalPages) return unavailable("picker_page_unavailable");
      pagination.changePage(page);
      return { status: "ok" };
    },
  });
  if (state.status !== "ready" || state.current?.() === false) return { context, actions };
  const check = (value: string) => value !== state.revision ? unavailable("selection_changed")
    : state.current?.() === false ? unavailable("picker_target_changed") : undefined;
  actions.setSelection = definePageAction({
    interfaceOnly: true,
    description: "Set the picker selection without applying the draft. Use IDs from this picker. Keep the whole request under 8192 characters. For large selections, send batches of 25 using replace first, then add with the latest revision.",
    input: revision.extend({ ids: z.array(key).max(200), mode: z.enum(["replace", "add", "remove"]).optional() })
      .refine((args) => JSON.stringify(args).length <= 8192),
    run: ({ selectionRevision, ids, mode = "replace" }) => {
      const error = check(selectionRevision);
      if (error) return error;
      const maximum = state.multiple ? state.maximum ?? Infinity : 1;
      const selected = new Set(state.selected.map(({ id }) => id));
      const available = mode === "remove" ? selected : new Set([...state.candidates.map(({ id }) => id), ...selected]);
      const requested = new Set(ids.map(resolve));
      const resolved = [...requested].filter((id): id is string => id !== undefined && available.has(id));
      if (resolved.length !== ids.length) return unavailable("invalid_selection");
      const next = mode === "replace" ? resolved
        : mode === "add" ? [...new Set([...selected, ...resolved])]
        : [...selected].filter((id) => !requested.has(id));
      if (next.length > maximum) return unavailable("invalid_selection");
      state.setSelection(next);
      return { status: "ok", output: { requestedCount: next.length } };
    },
  });
  if ((state.selected.length || state.allowEmpty) && state.canApply !== false) {
    const needsRegistration = state.selected.some((item) => item.requiresRegistration);
    if (!needsRegistration) actions.applySelection = defineClosingPageAction({
      description: state.readBackControl
        ? "Apply the selection, close this picker, and return the actual parent draft value in draftReadBack."
        : "Apply the selection to the parent draft and close this picker. Rediscover the parent to verify the result.",
      input: revision,
      run: ({ selectionRevision }) => check(selectionRevision) ?? (state.apply()
        ? { status: "ok",
            output: { requestedCount: state.selected.length,
              ...(state.readBackControl ? selectionPreview() : {}) },
            ...(state.readBackControl ? { readBackControl: state.readBackControl() } : {}) }
        : unavailable("selection_not_applied")),
    });
    if (needsRegistration && state.register) actions.registerAndApply = definePageAction({
      description: "Ask the user to confirm registration of unregistered storage files as CMS Assets, then apply them to the draft. This can write to the service. Check the operation receipt afterward.",
      input: revision,
      run: ({ selectionRevision }, signal) => check(selectionRevision) ?? state.register!(signal),
    });
  }
  return { context, actions };
}

export function ResourcePickerAgent({ enabled = true, ...state }: Omit<PickerState, "revision"> & { enabled?: boolean }) {
  const keyScope = useRef({});
  const signature = JSON.stringify([
    state.target, state.status, state.canApply, state.allowEmpty, state.multiple, state.maximum, state.pagination?.page, state.pagination?.totalPages,
    state.candidates.map(candidateRevision),
    state.selected.map(candidateRevision),
  ]);
  const revision = useMemo(() => crypto.randomUUID(), [signature]);
  useComponentAgent("picker", () => resourcePickerAgent({ ...state, revision }, keyScope.current), enabled);
  return null;
}

function candidateRevision({ id, label, kind, path, remark, requiresRegistration }: PickerCandidate) {
  return [id, label, kind, path, remark, requiresRegistration];
}

export function useFormControlPicker(kind: ResourcePickerKind) {
  return useContext(FormControlPickerContext)?.kind === kind;
}
