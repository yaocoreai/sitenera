import { useEffect, useRef, useState } from "react";
import { get, type FieldPath, type FieldValues, type UseFormReturn } from "react-hook-form";
import { normalizeFormFieldPath, readFormFieldValue } from "@admin/common/form/form-path";

type FormChangePayload = {
  name?: unknown;
  type?: unknown;
  values?: unknown;
};

type FormChangeSubject = {
  subscribe: (observer: { next: (payload: FormChangePayload) => void }) => { unsubscribe: () => void };
};

type FormChange = { name?: string; type?: string };

export function subscribeToFormValueChanges<TValues extends FieldValues>(
  { control, watch }: Pick<UseFormReturn<TValues>, "control" | "watch">,
  onChange: (info: FormChange) => void,
) {
  const subject = formChangeSubject(control);
  if (!subject) {
    const subscription = watch((_values, info) => {
      onChange({ name: info.name && normalizeFormFieldPath(info.name), type: info.type });
    });
    return () => subscription.unsubscribe();
  }
  const subscription = subject.subscribe({
    next: (payload) => {
      if (!isFormValueChange(payload)) return;
      onChange({
        name: typeof payload.name === "string" ? normalizeFormFieldPath(payload.name) : undefined,
        type: typeof payload.type === "string" ? payload.type : undefined,
      });
    },
  });
  return () => subscription.unsubscribe();
}

export function subscribeToFormChanges<TValues extends FieldValues>(
  methods: Pick<UseFormReturn<TValues>, "control" | "getValues" | "watch">,
  onChange: (values: TValues, info: FormChange) => void,
) {
  return subscribeToFormValueChanges(methods, (info) => onChange(methods.getValues(), info));
}

export function useFormValueChanges<TValues extends FieldValues>(
  methods: UseFormReturn<TValues>,
  active: boolean,
  relevant?: (name: string | undefined) => boolean,
) {
  const [, setRevision] = useState(0);
  const relevantRef = useRef(relevant);
  relevantRef.current = relevant;
  const { control, watch } = methods;
  useEffect(() => {
    if (!active) return undefined;
    return subscribeToFormValueChanges({ control, watch }, (info) => {
      if (relevantRef.current && !relevantRef.current(info.name)) return;
      setRevision((revision) => revision + 1);
    });
  }, [active, control, watch]);
}

export function useTrackedFormValues<TValues extends FieldValues>(
  methods: UseFormReturn<TValues>,
  active: boolean,
  relevant?: (name: string | undefined) => boolean,
): TValues {
  useFormValueChanges(methods, active, relevant);
  return methods.getValues();
}

export function useStoredFieldValue<TValues extends FieldValues>(
  methods: UseFormReturn<TValues>,
  name: FieldPath<TValues>,
) {
  const { control, watch } = methods;
  const pendingWrite = useRef<{ path: string; notified: boolean } | null>(null);
  const [value, setValue] = useState<unknown>(() => readFormFieldValue(control, name));
  useEffect(() => {
    const path = normalizeFormFieldPath(name);
    const refresh = (changedName?: string) => {
      const write = pendingWrite.current;
      if (write && !write.notified && changedName === write.path) {
        write.notified = true;
        return;
      }
      const childChanged = changedName?.startsWith(`${path}.`);
      if (changedName && changedName !== path && !childChanged && !path.startsWith(`${changedName}.`)) return;
      const current: unknown = readFormFieldValue(control, name);
      if (childChanged && current && typeof current === "object") {
        setValue(Array.isArray(current) ? current.slice() : { ...current });
        return;
      }
      setValue(current);
    };
    refresh();
    return subscribeToFormValueChanges({ control, watch }, (info) => refresh(info.name));
  }, [control, name, watch]);
  const writeForm = (path: string, next: unknown) => {
    const fieldPath = path as FieldPath<TValues>;
    const previousWrite = pendingWrite.current;
    pendingWrite.current = { path: normalizeFormFieldPath(path), notified: false };
    try {
      const field = get(methods.control._fields, fieldPath);
      const defaultValue = next == null ? get(methods.control._defaultValues, fieldPath) : undefined;
      if (!field?._f && (field || (defaultValue && typeof defaultValue === "object"))) {
        methods.register(fieldPath);
      }
      methods.setValue(fieldPath, next as never, { shouldDirty: true });
    } finally {
      pendingWrite.current = previousWrite;
    }
  };
  const commit = (next: unknown, leaf?: { path: string; value: unknown; refresh?: boolean } | { refresh: false }) => {
    if (leaf?.refresh !== false) setValue(next);
    if (leaf && "path" in leaf) {
      writeForm(`${name}.${leaf.path}`, leaf.value);
      return;
    }
    writeForm(name, next);
  };
  return [value, commit] as const;
}

function formChangeSubject(control: object) {
  return (control as { _subjects?: { state?: FormChangeSubject } })._subjects?.state;
}

function isFormValueChange(payload: FormChangePayload) {
  if (typeof payload.type === "string") return true;
  if (typeof payload.name === "string" && "values" in payload) return true;
  return payload.name == null && payload.type == null && payload.values != null && typeof payload.values === "object";
}
