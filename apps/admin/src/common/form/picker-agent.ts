import { useContext, useLayoutEffect, useRef } from "react";
import { useFormContext } from "react-hook-form";
import { z } from "zod";
import { useComponentAgent } from "../agent/components";
import { definePageAction, type PageActionResult } from "../agent/runtime";
import type { PickerCandidate, PickerGuard, ResourcePickerKind } from "../agent/picker";
import { FormAgentInstanceContext, ParentFormAgentContext } from "./agent";
import { useBindingPathPrefix, joinBindingPath } from "./field-chrome-context";
import { sameFormObjectDraftValue } from "./form-draft-merge";
import type { AssistantJson } from "@admin/api/modules/ai";

export const pickerModes = ["set", "append", "replaceItem", "editSelection"] as const;
export type PickerMode = typeof pickerModes[number];

export function usePickerDraftReadBack(enabled: boolean, field: string) {
  const formPath = useBindingPathPrefix();
  const instance = useContext(FormAgentInstanceContext);
  const written = useRef<NonNullable<PageActionResult["readBackControl"]>>(undefined);
  return {
    record(value: AssistantJson) {
      const formId = instance?.current;
      written.current = enabled && formId
        ? { formId, ...(formPath ? { formPath } : {}), field, expected: structuredClone(value) } : undefined;
    },
    readBackControl: enabled && instance ? () => written.current : undefined,
  };
}

export function FieldPickerAgent({ enabled, field, label, kind, identity, modes, items, sources, open }: {
  enabled: boolean;
  field: string;
  label: string;
  kind: ResourcePickerKind;
  identity?: string;
  modes: readonly PickerMode[];
  items: readonly PickerCandidate[];
  sources?: readonly { id: string; label: string }[];
  open: (request: { mode: PickerMode; itemId?: string; sourceId?: string }, current: PickerGuard) => boolean;
}) {
  const parent = useContext(ParentFormAgentContext);
  const form = useFormContext();
  const path = joinBindingPath(useBindingPathPrefix(), field);
  const binding = useRef<object | null>(null);
  const revision = useRef<{ value: unknown; id: string }>(undefined);
  useLayoutEffect(() => {
    binding.current = parent === "inactive" ? null : {};
    revision.current = undefined;
    return () => { binding.current = null; };
  }, [parent, path, identity]);
  function readRevision() {
    const value = form.getValues();
    if (!revision.current || !sameFormObjectDraftValue(revision.current.value, value)) {
      revision.current = { value: structuredClone(value), id: crypto.randomUUID() };
    }
    return revision.current;
  }
  useComponentAgent("resourceField", () => {
    const live = readRevision();
    const owner = binding.current;
    return {
      context: { field: path, label, resourceKind: kind, modes },
      actions: {
        inspect: definePageAction({
          readOnly: true,
          description: "Read the resource field, current references and available sources. Use each returned offset to continue its list.",
          input: z.strictObject({ offset: z.number().int().min(0).optional(), sourceOffset: z.number().int().min(0).optional() }),
          run: ({ offset = 0, sourceOffset = 0 }) => ({ status: "ok", output: {
            field: path, label, resourceKind: kind, modes, draftRevision: live.id,
            items: items.slice(offset, offset + 30).map((item) => ({ ...item, label: item.label.slice(0, 180) })),
            nextOffset: offset + 30 < items.length ? offset + 30 : null,
            sources: sources?.slice(sourceOffset, sourceOffset + 40).map((source) => ({ ...source, label: source.label.slice(0, 180) })) ?? [],
            nextSourceOffset: sourceOffset + 40 < (sources?.length ?? 0) ? sourceOffset + 40 : null,
          } }),
        }),
        ...(modes.length ? { openPicker: definePageAction({
          interfaceOnly: true,
          description: "Open the registered resource picker for this field. Read its actions after it opens.",
          input: z.strictObject({
            draftRevision: z.uuid(), mode: z.enum(pickerModes),
            itemId: z.string().min(1).max(256).optional(), sourceId: z.string().min(1).max(256).optional(),
          }),
          run: ({ draftRevision, ...request }): PageActionResult => {
            const current = () => owner !== null && binding.current === owner && sameFormObjectDraftValue(live.value, form.getValues());
            const valid = draftRevision === live.id && current() && modes.includes(request.mode) &&
              (request.mode === "replaceItem"
                ? Boolean(request.itemId && items.filter(({ id }) => id === request.itemId).length === 1)
                : request.itemId === undefined) &&
              (!request.sourceId || sources?.some(({ id }) => id === request.sourceId));
            return valid && open(request, current) ? { status: "ok", output: { field: path } }
              : { status: "unavailable", output: { reason: "picker_target_changed_or_unavailable" } };
          },
        }) } : {}),
      },
    };
  }, enabled && parent !== "inactive");
  return null;
}
