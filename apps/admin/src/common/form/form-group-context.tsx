import { createContext, useContext } from 'react';
import type { ReactNode } from 'react';

type FormGroupContextValue = {
  activeGroup?: string;
  setActiveGroup: (value: string) => void;
};

const FormGroupContext = createContext<FormGroupContextValue | null>(null);

export function FormGroupProvider({
  value,
  children,
}: {
  value: FormGroupContextValue;
  children: ReactNode;
}) {
  return <FormGroupContext.Provider value={value}>{children}</FormGroupContext.Provider>;
}

export function useFormGroupContext() {
  const context = useContext(FormGroupContext);

  if (!context) {
    throw new Error('useFormGroupContext must be used within FormGroupProvider');
  }

  return context;
}
