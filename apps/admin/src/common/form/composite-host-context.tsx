import type { ReactNode } from "react";
import { createContext, useContext } from "react";

export type CompositeFrameSummary = {
  title?: ReactNode;
  breadcrumbLabel?: string;
  description?: string;
  literal?: boolean;
};

export type CompositeFrameInput = {
  title: string;
  description?: string;
  breadcrumbLabel: string;
  /** Live title and path. Called with the current draft so nested sheets stay identifiable. */
  summarize?: (draft: unknown) => CompositeFrameSummary;
  value: unknown;
  disabled?: boolean;
  onLiveChange: (value: unknown, changedName?: string) => void;
  render: (props: {
    value: unknown;
    onChange: (value: unknown, changedName?: string) => void;
    disabled?: boolean;
  }) => ReactNode;
};

export type CompositeHostApi = {
  isOpen: boolean;
  depth: number;
  openRoot: (frame: CompositeFrameInput) => void;
  push: (frame: CompositeFrameInput) => void;
  jumpTo: (index: number) => void;
};

/** Injection point for AppForm composite Sheet; null outside AppForm. */
export const CompositeHostContext = createContext<CompositeHostApi | null>(null);

export function useOptionalCompositeHost(): CompositeHostApi | null {
  return useContext(CompositeHostContext);
}
