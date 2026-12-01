import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  FormProvider,
  useForm,
  type FieldErrors,
} from "react-hook-form";

import { createFormDraftRevision, FormAgentInstanceContext, ParentFormAgentContext, useMountedFormAgent, type FormDraftAgent } from "@admin/common/form/agent";
import { CompositeAgentContext } from "@admin/common/form/composite-agent";
import { NestedFieldChromeProvider } from "@admin/common/form/field-chrome-context";
import { FormDraftSourceContext, type FormDraftSource } from "@admin/common/form/form-draft-source";
import { mergeFormObjectDraftChanges, resolveFormDraftPath, sameFormObjectDraftValue } from "@admin/common/form/form-draft-merge";
import { useFormSize } from "@admin/common/form/form-size";
import { readFormFieldValue, readFormPath, withFormPathValue } from "@admin/common/form/form-path";
import { subscribeToFormValueChanges, useFormValueChanges } from "@admin/common/form/form-value-subscription";
import {
  getDefaultActiveGroup,
  getFormGridStyle,
  matchFieldGroup,
  matchVisibilityCondition,
  visibilityFieldChanged,
  visibilityWatchFields,
} from "@admin/common/form/form-control-utils";
import { FormFieldRenderer } from "@admin/common/form/form-field-renderer";
import { FormGroupProvider } from "@admin/common/form/form-group-context";
import { useResolvedFormControls } from "@admin/common/form/registry-context";
import { formObjectFieldPiece } from "@admin/common/form/object/object-control-utils";
import type {
  AppFormGridCount,
  AppFormResponsiveValue,
  FormControlRegistry,
  FormFieldSchema,
  FormObjectValue,
} from "@admin/common/form/types";
import { cn } from "@admin/common/utils/style";

type ObjectFieldsEditorProps = {
  value: FormObjectValue;
  source?: FormDraftSource<FormObjectValue | undefined>;
  fields: FormFieldSchema<FormObjectValue>[];
  columns?: AppFormGridCount | AppFormResponsiveValue<AppFormGridCount>;
  controls?: FormControlRegistry<FormObjectValue>;
  disabled?: boolean;
  errors?: FieldErrors<FormObjectValue>;
  /** Absolute binding path of this object/array item. Nested type fields reuse the same chrome + bind. */
  bindingPathPrefix?: string;
  onChange: (value: FormObjectValue, changedName?: string) => void;
};

const unrestrictedAgentAccess = {
  read: () => true,
  subscribe: () => () => {},
};

function snapshotDraft<T>(value: T): T {
  if (!value || typeof value !== "object") return value;
  try {
    return structuredClone(value);
  } catch {
    return value;
  }
}

function collectErrorMessages(
  errors: unknown,
  prefix = "",
): Array<{ path: string; message: string }> {
  if (!errors || typeof errors !== "object") return [];

  const record = errors as Record<string, unknown>;
  const ownMessage =
    typeof record.message === "string" ? record.message : undefined;
  const ownEntry =
    ownMessage && prefix ? [{ path: prefix, message: ownMessage }] : [];

  return Object.entries(record).reduce<Array<{ path: string; message: string }>>(
    (result, [key, value]) => {
      if (key === "message" || key === "type" || key === "ref") return result;
      const path = prefix ? `${prefix}.${key}` : key;
      return [...result, ...collectErrorMessages(value, path)];
    },
    ownEntry,
  );
}

export function ObjectFieldsEditor({
  value,
  source,
  fields,
  columns = 1,
  controls,
  disabled = false,
  errors,
  bindingPathPrefix,
  onChange,
}: ObjectFieldsEditorProps) {
  const formSize = useFormSize();
  const inheritedAgent = useContext(ParentFormAgentContext);
  const agentAccess = source?.agentAccess ?? unrestrictedAgentAccess;
  const agentAvailable = useSyncExternalStore(agentAccess.subscribe, agentAccess.read, agentAccess.read);
  const parentAgent = agentAvailable ? inheritedAgent : "inactive";
  const parentBeforeWrite = useContext(CompositeAgentContext)?.beforeWrite;
  const [readAgentRevision] = useState(createFormDraftRevision);
  const draftRevision = useRef(0);
  const methods = useForm<FormObjectValue>({ defaultValues: value });
  const resolvedControls = useResolvedFormControls(controls);
  const visibilityFields = useMemo(() => visibilityWatchFields(fields.map((field) => field.visibleWhen)), [fields]);
  const tracksVisibility = visibilityFields === undefined || visibilityFields.length > 0;
  useFormValueChanges(methods, tracksVisibility && !source, (name) => visibilityFieldChanged(name, visibilityFields));
  const [sourceVisibility, setSourceVisibility] = useState<string | null>(null);
  const [activeGroup, setActiveGroup] = useState<string | undefined>(() =>
    getDefaultActiveGroup(fields),
  );
  const onChangeRef = useRef(onChange);
  const [initialValue] = useState(value);
  const lastDraftRef = useRef<{ name?: string; piece?: unknown }>({});
  const previousLocalDraft = useRef<FormObjectValue | null>(null);
  const changedPaths = useRef(new Set<string>());
  const hasLiveFieldPath = useCallback((live: FormObjectValue, name: string) =>
    resolveFormDraftPath(previousLocalDraft.current ?? initialValue, live, name, false) !== undefined, [initialValue]);
  const matchesLiveField = useCallback((live: FormObjectValue, field: FormFieldSchema<FormObjectValue>) =>
    matchVisibilityCondition(live, field.visibleWhen) &&
    (!("name" in field) || !field.name || hasLiveFieldPath(live, field.name)), [hasLiveFieldPath]);

  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  useLayoutEffect(() => {
    if (!source) return;
    const refresh = () => {
      const live = source.read();
      setSourceVisibility(live ? fields.map((field) => matchesLiveField(live, field) ? "1" : "0").join("") : "");
    };
    refresh();
    return source.subscribe(() => {
      draftRevision.current++;
      refresh();
    });
  }, [fields, source, matchesLiveField]);

  const publishChange = useCallback((name: string | undefined, force = false) => {
    const before = previousLocalDraft.current ?? initialValue;
    const previous = lastDraftRef.current;
    if (name) {
      const fieldValue = readFormFieldValue(methods.control, name);
      const piece = formObjectFieldPiece(fieldValue);
      if (!force && previous.name === name && previous.piece === piece) return;
      lastDraftRef.current = { name, piece };
      previousLocalDraft.current = withFormPathValue(before, name, snapshotDraft(fieldValue));
      if (!source) {
        onChangeRef.current({ ...initialValue, ...methods.getValues() }, name);
        return;
      }
      const live = source.read();
      const target = live && resolveFormDraftPath(before, live, name, false);
      if (!live || !target) return;
      changedPaths.current.add(name);
      onChangeRef.current(withFormPathValue(live, target, fieldValue), name);
      return;
    }

    const draft = { ...initialValue, ...methods.getValues() };
    if (!force && !previous.name && sameFormObjectDraftValue(before, draft)) return;
    lastDraftRef.current = {};
    previousLocalDraft.current = snapshotDraft(draft);
    if (!source) {
      onChangeRef.current(draft);
      return;
    }
    const live = source.read();
    if (!live) return;
    const merged = mergeFormObjectDraftChanges(live, before, draft, changedPaths.current);
    changedPaths.current.clear();
    if (merged !== live) onChangeRef.current(merged);
  }, [initialValue, methods, source]);

  useEffect(() => {
    previousLocalDraft.current ??= snapshotDraft(initialValue);
    return subscribeToFormValueChanges(methods, (info) => {
      if (info.type === "blur" || info.type === "focusout") return;
      draftRevision.current++;
      publishChange(info.name);
    });
  }, [initialValue, methods, publishChange]);

  useEffect(() => {
    methods.clearErrors();
    collectErrorMessages(errors).forEach(({ path, message }) => {
      methods.setError(path, { type: "parent", message });
    });
  }, [errors, methods]);

  const layout = useMemo(() => ({ columns }), [columns]);
  const fieldsForValues = (current: FormObjectValue) => fields.filter((field) =>
    matchFieldGroup(activeGroup, field) && matchVisibilityCondition(current, field.visibleWhen),
  );
  const visibleFields = source && sourceVisibility !== null
    ? fields.filter((field, index) => sourceVisibility[index] === "1" && matchFieldGroup(activeGroup, field))
    : fieldsForValues({ ...initialValue, ...methods.getValues() });

  const draft: FormDraftAgent<FormObjectValue> | undefined = parentAgent === "active" ? {
    label: "Nested form draft",
    path: bindingPathPrefix,
    revision: () => readAgentRevision(draftRevision.current, activeGroup),
    isAvailable: () => !source || source.read() !== undefined,
    read: (name) => !agentAccess.read() ? undefined : source ? readFormPath(source.read(), name) : methods.getValues(name),
    readAll: () => !agentAccess.read() ? undefined : source ? source.read() : methods.getValues(),
    readFieldIssue: (name) => {
      if (!agentAccess.read() || (source && !source.read())) return;
      const localError = methods.getFieldState(name).error;
      const error = source?.readFieldError?.(name) ??
        (source?.readFieldError && localError?.type === "parent" ? undefined : localError);
      return error?.message ? { field: name, message: error.message.slice(0, 240), code: error.type } : undefined;
    },
    beforeWrite: () => agentAccess.read()
      ? parentBeforeWrite?.() ?? source?.beforeWrite?.()
      : "nested_target_unavailable",
    patch: (changes) => {
      if (source) {
        const live = source.read();
        if (!live || changes.some(([name]) => !hasLiveFieldPath(live, name))) return "draft_target_removed";
      }
      if (changes.length > 1 && changes.some(([name]) => visibilityFieldChanged(name, visibilityFields))) return "change_controlling_fields_separately";
      for (const [name, next] of changes) {
        const sameLocalValue = sameFormObjectDraftValue(methods.getValues(name), next);
        const needsPublish = source && sameLocalValue &&
          !sameFormObjectDraftValue(readFormPath(source.read(), name), next);
        if (!sameLocalValue || needsPublish) methods.clearErrors(name);
        methods.setValue(name, next, { shouldDirty: true, shouldTouch: true });
        if (needsPublish) publishChange(name, true);
      }
    },
  } : undefined;
  const { compositeControls, instance } = useMountedFormAgent({
    control: methods.control, controls: resolvedControls, fields: visibleFields,
    readFields: draft ? () => {
      if (!agentAccess.read()) return [];
      if (!source) return fieldsForValues(methods.getValues());
      const live = source.read();
      return live ? fields.filter((field) => matchFieldGroup(activeGroup, field) && matchesLiveField(live, field)) : [];
    } : undefined,
    activeGroup, setActiveGroup, disabled, draft, enabled: parentAgent !== "inactive",
  });

  const grid = (
    <FormProvider {...methods}>
      <FormGroupProvider value={{ activeGroup, setActiveGroup }}>
        <div
          className={cn(
            "grid [grid-template-columns:repeat(var(--app-form-columns),minmax(0,1fr))] sm:[grid-template-columns:repeat(var(--app-form-columns-sm,var(--app-form-columns)),minmax(0,1fr))] md:[grid-template-columns:repeat(var(--app-form-columns-md,var(--app-form-columns-sm,var(--app-form-columns))),minmax(0,1fr))] lg:[grid-template-columns:repeat(var(--app-form-columns-lg,var(--app-form-columns-md,var(--app-form-columns-sm,var(--app-form-columns)))),minmax(0,1fr))] xl:[grid-template-columns:repeat(var(--app-form-columns-xl,var(--app-form-columns-lg,var(--app-form-columns-md,var(--app-form-columns-sm,var(--app-form-columns))))),minmax(0,1fr))] 2xl:[grid-template-columns:repeat(var(--app-form-columns-2xl,var(--app-form-columns-xl,var(--app-form-columns-lg,var(--app-form-columns-md,var(--app-form-columns-sm,var(--app-form-columns)))))),minmax(0,1fr))]",
            formSize === "sm" ? "gap-4" : "gap-5",
          )}
          style={getFormGridStyle(layout)}
        >
          {visibleFields.map((field, index) => (
            <FormFieldRenderer
              key={
                field.key ??
                ("name" in field ? field.name : undefined) ??
                `${field.type}-${index}`
              }
              fieldSchema={field}
              controls={resolvedControls}
              layout={layout}
              disabled={disabled}
            />
          ))}
        </div>
      </FormGroupProvider>
    </FormProvider>
  );

  return (
    <FormDraftSourceContext.Provider value={source ?? null}>
      <ParentFormAgentContext.Provider value={parentAgent}>
      <FormAgentInstanceContext.Provider value={draft ? instance : null}>
      <CompositeAgentContext.Provider value={draft ? { controls: compositeControls, beforeWrite: draft.beforeWrite } : null}>
      {bindingPathPrefix ? (
        <NestedFieldChromeProvider pathPrefix={bindingPathPrefix}>{grid}</NestedFieldChromeProvider>
      ) : grid}
      </CompositeAgentContext.Provider>
      </FormAgentInstanceContext.Provider>
      </ParentFormAgentContext.Provider>
    </FormDraftSourceContext.Provider>
  );
}
