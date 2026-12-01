import { createContext, useContext, useMemo, type ReactNode } from 'react';
import type { FieldValues } from 'react-hook-form';

import { mergeFormControlLayers } from '@admin/common/form/registry';
import type { FormControlRegistry } from '@admin/common/form/types';

const FormControlLayerContext = createContext<readonly FormControlRegistry[]>([]);

type AppFormPublication = {
  ready: boolean;
  error: Error | null;
};

const AppFormPublicationContext = createContext<AppFormPublication>({ ready: false, error: null });

export function AppFormPublicationProvider({
  ready,
  error,
  children,
}: AppFormPublication & { children: ReactNode }) {
  const value = useMemo(() => ({ ready, error }), [ready, error]);
  return <AppFormPublicationContext.Provider value={value}>{children}</AppFormPublicationContext.Provider>;
}

export function useAppFormPublication() {
  return useContext(AppFormPublicationContext);
}

export function FormControlLayer({
  registry,
  children,
}: {
  registry: FormControlRegistry;
  children: ReactNode;
}) {
  const parent = useContext(FormControlLayerContext);
  const value = useMemo(() => [...parent, registry], [parent, registry]);
  return <FormControlLayerContext.Provider value={value}>{children}</FormControlLayerContext.Provider>;
}

export function useResolvedFormControls<TValues extends FieldValues>(
  controls: FormControlRegistry<TValues> | undefined,
) {
  const layers = useContext(FormControlLayerContext);
  return useMemo(
    () => mergeFormControlLayers({} as FormControlRegistry<TValues>, layers, controls),
    [layers, controls],
  );
}
