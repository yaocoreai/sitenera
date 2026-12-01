import { msg, t } from "@admin/common/i18n";
import type { FieldError, FieldValues, Path } from "react-hook-form";
import { z } from "zod";
import type { AssistantJson } from "../../api/modules/ai.ts";
import { takeAgentResultPage } from "../agent/result-page.ts";
import { definePageAction } from "../agent/runtime.ts";
import { matchVisibilityCondition } from "../form/form-control-utils.ts";
import { normalizeFormFieldPath, readFormPath } from "../form/form-path.ts";
import type { FormFieldOption, FormFieldSchema, FormQueryValueCodec } from "../form/types.ts";
import type { AppDataFilterFormProps } from "./types.ts";
import { isLocalFilterPath, localFilterPaths } from "./data-filter-paths.ts";

export function dataFilterActionLabels(submitLabel = msg("Search"), resetLabel = msg("Reset")) {
  return { submitLabel, resetLabel };
}

type MountedFilterState = { actions: ReadonlyMap<string, boolean>; submitting: boolean };

export function readMountedFilterState(panel: HTMLDivElement | null): MountedFilterState | undefined {
  const form = panel?.querySelector("form");
  if (!form) return;
  const actions = new Map<string, boolean>();
  for (const button of form.querySelectorAll<HTMLButtonElement>("button[data-form-action]")) {
    if (!button.dataset.formAction || button.form !== form || !button.getClientRects().length) continue;
    actions.set(button.dataset.formAction, button.matches(":disabled"));
  }
  return { actions, submitting: form.dataset.formSubmitting === "true" };
}

function scalarFilterValue(value: unknown): AssistantJson | undefined {
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.length <= 320) return value;
}

function filterValue(value: unknown, codec: FormQueryValueCodec | false | undefined): AssistantJson | undefined {
  if (Array.isArray(value) && value.length <= 20) {
    const values = value.map(scalarFilterValue);
    if (values.every((part) => part !== undefined) && JSON.stringify(values).length <= 1600) return values;
  }
  const scalar = scalarFilterValue(value);
  if (scalar !== undefined) return scalar;
  if (!codec || !value || typeof value !== "object" || Array.isArray(value)) return undefined;
  try {
    const encoded = codec.encode(value);
    if (encoded && typeof encoded === "object" && "id" in encoded && typeof encoded.id === "string" &&
        "reference" in encoded && typeof encoded.reference === "string" &&
        JSON.stringify([encoded.id, encoded.reference]).length <= 600) {
      return { id: encoded.id, reference: encoded.reference };
    }
  } catch {
    return undefined;
  }
}

function privateField<TValues extends FieldValues>(field: FormFieldSchema<TValues>) {
  const inputType = String(field.props?.inputType ?? "").toLowerCase();
  return field.type === "hidden" || field.type === "password" || inputType === "hidden" || inputType === "password" ||
    ("agentHidden" in field && field.agentHidden);
}

function filterOptions(
  options: readonly FormFieldOption[],
  parentPath: readonly string[] = [],
  parentDisabled = false,
): { label: string; value: string | null; disabled: boolean; parentPath?: readonly string[] | null }[] {
  return options.flatMap((option) => {
    const label = (option.literal ? option.label : t(option.label)).slice(0, 160);
    const value = JSON.stringify(option.value).length <= 1200 ? option.value : null;
    const disabled = parentDisabled || Boolean(option.disabled);
    return [
      { label, value, disabled, ...(parentPath.length ? {
        parentPath: JSON.stringify(parentPath).length <= 1200 ? parentPath : null,
      } : {}) },
      ...filterOptions(option.children ?? [], [...parentPath, option.value], disabled),
    ];
  });
}

export function readDataFilters<TValues extends FieldValues>(
  config: AppDataFilterFormProps<TValues>,
  visible: boolean,
  readDraft: () => TValues | undefined,
  readFieldError?: (name: Path<TValues>) => Pick<FieldError, "type" | "message"> | undefined,
  readMountedState?: () => MountedFilterState | undefined,
) {
  return definePageAction({
    readOnly: true,
    description: "Read this data view’s filter fields, applied values, draft values and current field validation errors when open, and configured search or reset controls. Pass field and optionOffset to page through a particular field’s static choices. This action does not apply filters.",
    input: z.strictObject({
      field: z.string().min(1).max(240).optional(),
      offset: z.number().int().min(0).default(0),
      optionOffset: z.number().int().min(0).default(0),
      limit: z.number().int().min(1).max(10).default(10),
    }),
    run: ({ field, offset, optionOffset, limit }) => {
      const applied = (config.query?.values ?? config.defaultValues) as TValues;
      const draft = visible ? readDraft() : undefined;
      const privatePaths = [
        ...localFilterPaths(config.fields),
        ...config.fields.flatMap((item) => "name" in item && item.name && privateField(item)
          ? [normalizeFormFieldPath(item.name)] : []),
      ];
      const fields = config.fields.flatMap((item) => {
        if (!("name" in item) || !item.name ||
            isLocalFilterPath(normalizeFormFieldPath(item.name), privatePaths) ||
            !matchVisibilityCondition(draft ?? applied, item.visibleWhen)) return [];
        return [{ ...item, name: item.name }];
      });
      const selected = field ? fields.filter(({ name }) => name === field) : fields;
      if (field && !selected.length) return { status: "unavailable" };
      const { submitLabel, resetLabel } = dataFilterActionLabels(config.submitLabel, config.resetLabel);
      const actions = config.actions ?? [
        { key: "reset", type: "reset", label: resetLabel },
        { key: "submit", type: "submit", label: submitLabel },
      ] as const;
      const mounted = visible ? readMountedState?.() : undefined;
      const liveActions = mounted?.actions;
      const useMountedActions = visible && Boolean(readMountedState);
      const firstOption = field ? optionOffset : 0;
      const prepared = selected.slice(offset, offset + limit).map((item) => {
        const appliedValue = filterValue(readFormPath(applied, item.name), item.queryValue);
        const draftValue = draft === undefined ? undefined : filterValue(readFormPath(draft, item.name), item.queryValue);
        const error = draft === undefined ? undefined : readFieldError?.(item.name);
        const options = takeAgentResultPage(filterOptions(item.options ?? []), firstOption, 10, field ? 6000 : 1800);
        return {
          name: item.name,
          label: t(item.label ?? item.name).slice(0, 160),
          type: item.type,
          required: Boolean(item.required),
          disabled: Boolean(mounted?.submitting || config.disabled || item.disabled || item.props?.readOnly || item.props?.mode === "readonly"),
          multiple: item.props?.multiple === true,
          searchable: Boolean(item.onSearch),
          ...(appliedValue !== undefined ? { appliedValue } : {}),
          ...(draftValue !== undefined ? { draftValue } : {}),
          ...(error?.message ? { error: { code: error.type.slice(0, 100), message: error.message.slice(0, 240) } } : {}),
          options: options.items,
          nextOptionOffset: options.nextOffset,
        };
      });
      const fieldPage = takeAgentResultPage(prepared, 0, limit, 18_000).items;
      const end = offset + fieldPage.length;
      return { status: "ok", output: {
        visible,
        hasDraft: draft !== undefined,
        ...(mounted ? { submitting: mounted.submitting } : {}),
        fields: fieldPage,
        actions: takeAgentResultPage(actions.filter((action) => useMountedActions ? liveActions?.has(action.key) :
          !("content" in action && action.content) &&
          matchVisibilityCondition(draft ?? applied, "visibleWhen" in action ? action.visibleWhen : undefined))
          .slice(0, 15).map((action) => ({
            key: action.key, label: t(action.label).slice(0, 160), type: action.type ?? "button",
            disabled: liveActions?.get(action.key) ?? (config.disabled ? true :
              "disabled" in action && typeof action.disabled === "function" ? null : Boolean("disabled" in action && action.disabled)),
          })), 0, 15, 6000).items,
        nextOffset: end < selected.length ? end : null,
      } };
    },
  });
}
