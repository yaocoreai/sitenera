import { sameFormObjectDraftValue } from "./form-draft-merge";
import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import type { FieldError, FieldValues, Path, UseFormReturn } from "react-hook-form";

import { normalizeFormFieldPath, readFormFieldValue, readFormPath } from "@admin/common/form/form-path";
import { subscribeToFormValueChanges } from "@admin/common/form/form-value-subscription";
import type { FormObjectValue, FormValueFieldSchema } from "@admin/common/form/types";

export function capturePickerTarget(read: () => unknown): () => boolean {
  const snapshot = structuredClone(read());
  return () => sameFormObjectDraftValue(snapshot, read());
}

export function usePickerTarget(read: () => unknown, identity: string, available: boolean) {
  const source = useContext(FormDraftSourceContext);
  const binding = useRef<{ identity: string; available: boolean }>(undefined);
  useLayoutEffect(() => {
    binding.current = { identity, available };
    return () => { binding.current = undefined; };
  }, [identity, available, source]);
  return (current?: () => boolean) => {
    const owner = binding.current;
    const matches = current ?? capturePickerTarget(read);
    const liveDraft = source?.read();
    const matchesSource = !source ? undefined : liveDraft === undefined ? () => false
      : capturePickerTarget(source.read);
    return () => owner?.available === true && binding.current === owner && matches() && (matchesSource?.() ?? true);
  };
}

export type FormDraftSource<T = unknown> = {
  read: () => T;
  readFieldError?: (name: string) => FieldError | undefined;
  subscribe: (onChange: () => void) => () => void;
  beforeWrite?: () => string | void;
  agentAccess?: {
    read: () => boolean;
    subscribe: (onChange: () => void) => () => void;
  };
};

export type FormFieldDraftSource<Values extends FieldValues> = FormDraftSource & {
  readParent: () => Values | undefined;
};

export const FormDraftSourceContext = createContext<FormDraftSource<FormObjectValue | undefined> | null>(null);

function createAgentAccess() {
  let available = false;
  const listeners = new Set<() => void>();
  return {
    read: () => available,
    subscribe(onChange: () => void) {
      listeners.add(onChange);
      return () => { listeners.delete(onChange); };
    },
    set(next: boolean) {
      if (available === next) return;
      available = next;
      for (const onChange of [...listeners]) onChange();
    },
  };
}

export function useFormDraftSource<TValues extends FieldValues>(
  methods: UseFormReturn<TValues>, field: FormValueFieldSchema<TValues>, disabled: boolean,
): FormFieldDraftSource<TValues> {
  const source = useContext(FormDraftSourceContext);
  const { name } = field;
  const path = normalizeFormFieldPath(name);
  const access = useMemo(createAgentAccess, [name]);
  const parentAccess = source?.agentAccess;
  const agentAccess = useMemo(() => parentAccess ? {
    read: () => access.read() && parentAccess.read(),
    subscribe(onChange: () => void) {
      const stopLocal = access.subscribe(onChange);
      const stopParent = parentAccess.subscribe(onChange);
      return () => { stopLocal(); stopParent(); };
    },
  } : access, [access, parentAccess]);
  const blocked = Boolean(disabled || field.disabled || field.agentHidden || field.agentInput === false ||
    field.props?.readOnly || field.props?.mode === "readonly");
  useLayoutEffect(() => {
    access.set(!blocked);
    return () => access.set(false);
  }, [access, blocked]);
  return {
    read: () => source ? readFormPath(source.read(), path) : readFormFieldValue(methods.control, name),
    readParent: () => source ? source.read() as TValues | undefined : methods.getValues(),
    readFieldError: (name) => {
      const fieldPath = `${path}.${name}`;
      const error = methods.getFieldState(fieldPath as Path<TValues>).error;
      return source?.readFieldError?.(fieldPath) ??
        (source?.readFieldError && error?.type === "parent" ? undefined : error);
    },
    beforeWrite: source?.beforeWrite,
    agentAccess,
    subscribe: source?.subscribe ?? ((onChange) => subscribeToFormValueChanges(methods, (info) => {
      if (info.type === "blur" || info.type === "focusout") return;
      if (!info.name || info.name === path || info.name.startsWith(`${path}.`) || path.startsWith(`${info.name}.`)) onChange();
    })),
  };
}

export function useTrackedFormDraftTarget<T extends object>(
  source: FormDraftSource,
  target: T | null,
  resolve: (target: T, value: unknown) => T | undefined,
) {
  const tracked = useRef<{ initial: T; current: T | undefined } | null>(null);
  useEffect(() => {
    if (!target) {
      tracked.current = null;
      return;
    }
    if (tracked.current?.initial !== target) tracked.current = { initial: target, current: target };
    const selection = tracked.current;
    const observe = () => {
      if (selection.current) selection.current = resolve(selection.current, source.read());
    };
    observe();
    return source.subscribe(observe);
  }, [resolve, source, target]);
  return () => tracked.current?.initial === target ? tracked.current.current : target ?? undefined;
}

export function useFormDraftReorder<T extends object>(source: FormDraftSource, resolve: (target: T, value: unknown) => T | undefined) {
  type Selection = { moved: T | undefined; over?: { id: string; target: T | undefined } };
  const active = useRef<{ selection: Selection; refresh: () => void; unsubscribe: () => void } | null>(null);
  const finish = () => {
    active.current?.unsubscribe();
    active.current = null;
  };
  useEffect(() => () => active.current?.unsubscribe(), []);

  return {
    start(target: T) {
      finish();
      const selection: Selection = { moved: target };
      const refresh = () => {
        if (!selection.moved) return;
        const value = source.read();
        selection.moved = resolve(selection.moved, value);
        if (selection.over?.target) selection.over.target = resolve(selection.over.target, value);
      };
      refresh();
      active.current = { selection, refresh, unsubscribe: source.subscribe(refresh) };
    },
    hover(id: string | null, target?: T) {
      const session = active.current;
      if (!session || session.selection.over?.id === id) return;
      session.selection.over = id === null ? undefined : { id, target };
      session.refresh();
    },
    readDrop(overId: string) {
      const session = active.current;
      if (!session || session.selection.over?.id !== overId) return undefined;
      session.refresh();
      const { moved, over } = session.selection;
      if (!moved || !over?.target) return undefined;
      return { moved, over: over.target };
    },
    finish,
  };
}
