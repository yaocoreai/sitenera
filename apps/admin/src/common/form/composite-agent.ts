import { createContext, useContext, useLayoutEffect, useRef } from "react";
import type { FormObjectValue } from "./types.ts";

export type CompositeAgentTarget = {
  address: string;
  position: number;
  value: FormObjectValue;
  editable: boolean;
  childCount?: number;
};

export type CompositeAgentControl = {
  list?: (parent: string | undefined, offset: number, limit: number) => {
    total: number;
    items: readonly CompositeAgentTarget[];
  } | undefined;
  open: (address: string | undefined) => boolean;
};

export type CompositeAgentControls = Map<string, CompositeAgentControl>;

export const CompositeAgentContext = createContext<{
  controls: CompositeAgentControls;
  beforeWrite?: () => string | void;
} | null>(null);

export function useCompositeAgentControl(name: string, control: CompositeAgentControl, enabled: boolean) {
  const controls = useContext(CompositeAgentContext)?.controls;
  const latest = useRef(control);
  useLayoutEffect(() => { latest.current = control; }, [control]);
  const hasList = Boolean(control.list);
  useLayoutEffect(() => {
    if (!enabled || !controls) return;
    const registration: CompositeAgentControl = {
      ...(hasList ? { list: (parent, offset, limit) => latest.current.list?.(parent, offset, limit) } : {}),
      open: (address) => latest.current.open(address),
    };
    controls.set(name, registration);
    return () => {
      if (controls.get(name) === registration) controls.delete(name);
    };
  }, [controls, enabled, hasList, name]);
}
