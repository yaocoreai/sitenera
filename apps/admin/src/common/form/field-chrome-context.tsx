import {
  createContext,
  useContext,
  useMemo,
  type ReactNode,
} from "react";

import type { FormFieldSchema } from "@admin/common/form/types";

/** Accepts any form values shape; nested chrome remaps `name` for binding paths. */
export type FormFieldActionFactory = (
  fieldSchema: FormFieldSchema<any>,
) => ReactNode;

const FormFieldActionFactoryContext = createContext<{
  before: FormFieldActionFactory | null;
  after: FormFieldActionFactory | null;
}>({ before: null, after: null });

const BindingPathPrefixContext = createContext<string | null>(null);

export function FormFieldActionFactoryProvider({
  before,
  after,
  children,
}: {
  before: FormFieldActionFactory | null;
  after: FormFieldActionFactory | null;
  children: ReactNode;
}) {
  const value = useMemo(() => ({ before, after }), [before, after]);
  return (
    <FormFieldActionFactoryContext.Provider value={value}>
      {children}
    </FormFieldActionFactoryContext.Provider>
  );
}

export function useFormFieldActionFactories() {
  return useContext(FormFieldActionFactoryContext);
}

export function useBindingPathPrefix() {
  return useContext(BindingPathPrefixContext);
}

/**
 * Scopes nested object/array/custom type fields under an absolute binding path.
 * Does not wrap/remap the action factory — FormFieldRenderer joins prefix + local name once.
 */
export function NestedFieldChromeProvider({
  pathPrefix,
  children,
}: {
  pathPrefix: string;
  children: ReactNode;
}) {
  return (
    <BindingPathPrefixContext.Provider value={pathPrefix}>
      {children}
    </BindingPathPrefixContext.Provider>
  );
}

export function joinBindingPath(
  parentPrefix: string | null,
  localName: string,
) {
  return parentPrefix ? `${parentPrefix}.${localName}` : localName;
}
