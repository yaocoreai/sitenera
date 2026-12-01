import { useRef, useState } from "react";
import type { FieldValues } from "react-hook-form";
import { useFormContext } from "react-hook-form";
import { ClipboardList } from "lucide-react";
import { useFormControlPicker, type PickerGuard } from "@admin/common/agent/picker";
import { FieldPickerAgent, usePickerDraftReadBack } from "@admin/common/form/picker-agent";
import { usePickerTarget } from "@admin/common/form/form-draft-source";

import type {
  FormControlComponentProps,
  FormValueFieldSchema,
} from "@admin/common/form/types";
import { FormField, FormItem } from "@admin/common/ui/form";
import { useResolvedIds } from "@admin/common/query/resolve-cached";
import { CmsReferenceValueField, CmsSelectTrigger, useCmsFormSiteId, useCmsSite } from "@admin/features/cms/public";
import { useSurveyApi } from "../hooks/use-survey-api";
import { loadSurveyReferences, surveyResolveScope } from "../lib/resolve-surveys";
import { surveyKind, surveyKindFact, type SurveyKind } from "../types/survey-kind.ts";
import { isCmsSurveyRef } from "../types/survey-ref.ts";
import { SurveySelectorSheet, type SurveySelectorRow } from "./survey-selector-sheet";
import { t, useUiText, msg } from "@admin/common/i18n";


type Reference = { reference: "survey"; id: string };

type ResolvedSurvey = {
  id: string;
  label: string;
  key?: string;
  kind?: string;
  status?: string;
};

function useSurveyReferences(ids: readonly string[]) {
  const surveyApi = useSurveyApi(useCmsSite());
  const stableIds = [...new Set(ids)].sort();
  const query = useResolvedIds({
    scope: surveyResolveScope(surveyApi.siteId),
    ids: stableIds,
    enabled: Boolean(surveyApi.siteId) && stableIds.length > 0,
    load: loadSurveyReferences(surveyApi.siteId),
    idOf: (item) => item.id,
  });
  const forms = (query.data ?? []).map((item): ResolvedSurvey => ({
    id: item.id,
    label: item.remark.trim() || item.id,
    ...(item.key ? { key: item.key } : {}),
    ...(item.kind ? { kind: item.kind } : {}),
    ...(item.status ? { status: item.status } : {}),
  }));
  return {
    ...query,
    data: new Map(forms.map((form) => [form.id, form])),
  };
}

function asFormRefs(value: unknown): Reference[] {
  const items = Array.isArray(value) ? value : value ? [value] : [];
  return items.filter((item): item is Reference => isCmsSurveyRef(item));
}

function surveyKindLabel(kind: string | undefined) {
  const known = surveyKind(kind);
  return known ? surveyKindFact(known).label : kind ?? "";
}

export function SurveyReferenceControl<TValues extends FieldValues>({
  fieldSchema,
  disabled,
}: FormControlComponentProps<TValues>) {
  const { control } = useFormContext<TValues>();
  const schema = fieldSchema as FormValueFieldSchema<TValues>;
  const [selectorTarget, setSelectorTarget] = useState<"add" | number>();
  const props = fieldSchema.props ?? {};
  const multiple = props.multiple === true;
  const siteId = useCmsFormSiteId();
  const kindFilter = surveyKind(props.kind);
  return (
    <FormField
      control={control}
      name={schema.name}
      render={({ field }) => (
        <CmsSurveyFieldContent
          field={field}
          references={asFormRefs(field.value)}
          multiple={multiple}
          disabled={Boolean(disabled)}
          selectorTarget={selectorTarget}
          setSelectorTarget={setSelectorTarget}
          props={props}
          siteId={siteId}
          kindFilter={kindFilter}
          schema={schema}
          description={fieldSchema.description}
        />
      )}
    />
  );
}

function CmsSurveyFieldContent({
  field,
  references,
  multiple,
  disabled,
  selectorTarget,
  setSelectorTarget,
  props,
  siteId,
  kindFilter,
  schema,
  description,
}: {
  field: { onChange: (value: unknown) => void; onBlur: () => void };
  references: Reference[];
  multiple: boolean;
  disabled: boolean;
  selectorTarget?: "add" | number;
  setSelectorTarget: (value: "add" | number | undefined) => void;
  props: Record<string, unknown>;
  siteId: string;
  kindFilter?: SurveyKind;
  schema: { name: string; label: string; required?: boolean; placeholder?: string };
  description?: string;
}) {
  const uiText = useUiText();
  const selectDisplay = props.display === "select";
  const noun = kindFilter === "collection" ? msg("Collection") : "Survey";
  const toReference = (id: string): Reference => ({ reference: "survey", id });
  const resolvedQuery = useSurveyReferences(references.map((item) => item.id));
  const resolved = resolvedQuery.data;
  const itemKeys = useRef<string[]>([]);
  const keySequence = useRef(0);
  const allocKey = () => {
    const key = `survey-${keySequence.current}`;
    keySequence.current += 1;
    return key;
  };
  while (itemKeys.current.length < references.length) itemKeys.current.push(allocKey());
  if (itemKeys.current.length > references.length) itemKeys.current.length = references.length;
  const maximum = Number(props.maxItems ?? Infinity);
  const canOpenSelector = Boolean(siteId) && !disabled;
  const agentEnabled = useFormControlPicker("survey");
  const { record, readBackControl } = usePickerDraftReadBack(agentEnabled, schema.name);
  const { getValues } = useFormContext();
  const liveGuard = useRef<PickerGuard | undefined>(undefined);
  const pickerIdentity = JSON.stringify([siteId, schema.name, kindFilter, multiple, maximum]);
  const captureTarget = usePickerTarget(getValues, pickerIdentity, canOpenSelector);
  function openPicker(target: "add" | number, current?: PickerGuard) {
    const issued = captureTarget(current);
    if (!issued()) return false;
    liveGuard.current = issued;
    setSelectorTarget(target);
    return true;
  }
  const commit = (next: Reference[]) => {
    const value = multiple ? next : (next[0] ?? null);
    record(value);
    field.onChange(value);
  };
  const reorder = (from: number, to: number) => {
    const next = [...references];
    const [item] = next.splice(from, 1);
    if (item) next.splice(to, 0, item);
    const [itemKey] = itemKeys.current.splice(from, 1);
    if (itemKey) itemKeys.current.splice(to, 0, itemKey);
    commit(next);
  };
  const replacing = !multiple || typeof selectorTarget === "number";
  const remaining = multiple && selectorTarget === "add" ? Math.max(0, maximum - references.length) : 1;
  const currentId = typeof selectorTarget === "number" ? references[selectorTarget]?.id : references[0]?.id;
  const applySelection = (items: SurveySelectorRow[]) => {
    if (!liveGuard.current?.() || !items.length) return false;
    const selected = items.map((item) => toReference(item.id));
    if (!multiple) commit(selected);
    else if (typeof selectorTarget === "number") {
      const nextItem = selected[0];
      if (!nextItem || !references[selectorTarget] ||
        references.some((item, index) => index !== selectorTarget && item.id === nextItem.id)) return false;
      const next = [...references];
      next[selectorTarget] = nextItem;
      commit(next);
    } else {
      const selectedIds = new Set(selected.map((item) => item.id));
      commit(
        [...references.filter((item) => !selectedIds.has(item.id)), ...selected].slice(0, maximum),
      );
    }
    return true;
  };
  const sheet = selectorTarget !== undefined && siteId ? (
    <SurveySelectorSheet
      open
      siteId={siteId}
      kind={kindFilter}
      multiple={!replacing}
      maximum={replacing ? 1 : remaining}
      selectedIds={!replacing || !currentId ? [] : [currentId]}
      agent={agentEnabled ? { field: schema.name, current: () => liveGuard.current?.() === true, readBackControl } : undefined}
      onOpenChange={(open) => {
        if (!open) {
          setSelectorTarget(undefined);
          field.onBlur();
        }
      }}
      onSelect={applySelection}
    />
  ) : null;
  const pickerAgent = <FieldPickerAgent
    enabled={agentEnabled && canOpenSelector && selectorTarget === undefined}
    kind="survey" field={schema.name} label={schema.label} identity={pickerIdentity}
    modes={multiple ? [...(references.length < maximum ? ["append" as const] : []),
      ...(references.length ? ["replaceItem" as const] : [])] : ["set"]}
    items={references.map((item, index) => ({ id: itemKeys.current[index]!, label: resolved.get(item.id)?.label ?? item.id }))}
    open={({ mode, itemId }, current) => {
      const index = itemKeys.current.indexOf(itemId ?? "");
      return mode === "replaceItem" ? index >= 0 && openPicker(index, current) : openPicker("add", current);
    }}
  />;
  const kindWarnings = kindFilter
    ? references.flatMap((item) => {
        const form = resolved.get(item.id);
        if (!form?.kind || form.kind === kindFilter) return [];
        return [
          <p key={`kind-${item.id}`} className="text-sm text-muted-foreground">
            {t("Selected form is a {actual}; this field expects a {expected}.", {
              actual: t(surveyKindLabel(form.kind)),
              expected: t(surveyKindLabel(kindFilter)),
            })}
          </p>,
        ];
      })
    : null;
  const detailFor = (id: string) => {
    const form = resolved.get(id);
    if (!form) return resolvedQuery.isLoading ? t("Resolving…") : t("Unavailable");
    const statusLabel =
      form.status === "published"
        ? t("Published")
        : form.status === "draft"
          ? t("Draft")
          : form.status === "closed"
            ? t("Closed")
            : t(form.status ?? "Unknown");
    return [form.key, t(surveyKindLabel(form.kind)), statusLabel].filter(Boolean).join(" · ") || t(noun);
  };

  if (selectDisplay) {
    return (
      <FormItem>
        {pickerAgent}
        <CmsSelectTrigger
          items={references.map((item, index) => ({
            key: itemKeys.current[index] ?? item.id,
            title: resolved.get(item.id)?.label ?? item.id,
          }))}
          fieldLabel={schema.label}
          fieldDescription={description}
          required={schema.required}
          multiple={multiple}
          disabled={!canOpenSelector}
          placeholder={schema.placeholder ? uiText(schema.placeholder) : t("Select {label}", { label: uiText(schema.label) })}
          onOpen={() => {
            if (canOpenSelector) openPicker("add");
          }}
          onRemove={(index) => {
            itemKeys.current.splice(index, 1);
            commit(references.filter((_, candidate) => candidate !== index));
          }}
          onClear={() => {
            itemKeys.current = [];
            commit([]);
          }}
        />
        {kindWarnings}
        {sheet}
      </FormItem>
    );
  }

  return (
    <FormItem>
      {pickerAgent}
      <CmsReferenceValueField
        items={references.map((item, index) => ({
          key: itemKeys.current[index] ?? `${item.id}:${index}`,
          title: resolved.get(item.id)?.label ?? item.id,
          description: detailFor(item.id),
          icon: <ClipboardList className="size-4" />,
        }))}
        fieldLabel={schema.label}
        fieldDescription={description}
        required={schema.required}
        itemLabel={noun}
        multiple={multiple}
        disabled={disabled}
        canAdd={Boolean(siteId) && (multiple ? references.length < maximum : references.length === 0)}
        addLabel={t("Select {label}", { label: t(noun) })}
        emptyText={t("No {type} selected.", { type: t(noun) })}
        onAdd={() => { openPicker("add"); }}
        onCopy={(index) => {
          if (!multiple || references.length >= maximum) return;
          const source = references[index];
          if (!source) return;
          const next = [...references];
          next.splice(index + 1, 0, { ...source });
          itemKeys.current.splice(index + 1, 0, allocKey());
          commit(next);
        }}
        canCopy={() => multiple && references.length < maximum}
        onEdit={(index) => { openPicker(index); }}
        onRemove={(index) => {
          itemKeys.current.splice(index, 1);
          commit(references.filter((_, candidate) => candidate !== index));
        }}
        onReorder={reorder}
      />
      {kindWarnings}
      {sheet}
    </FormItem>
  );
}
