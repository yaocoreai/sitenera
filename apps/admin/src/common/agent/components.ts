import { createContext, useContext, useLayoutEffect, useRef } from "react";
import type { AssistantJsonObject } from "@admin/api/modules/ai";
import { isTerminalOperationReceipt } from "./operations.ts";
import type { PageAgent } from "./runtime.ts";

type ComponentKind = "data" | "table" | "form" | "report" | "detail" | "tabs" | "picker" | "resourceField" | "panel";
export type ComponentAgent = Readonly<{
  id: string;
  kind: ComponentKind;
  signal: AbortSignal;
  modalPath?: readonly string[];
  read: () => PageAgent;
}>;

export const ComponentAgentContext = createContext<((agent: ComponentAgent) => () => void) | null>(null);
export const DataViewAgentContext = createContext<Readonly<{ id: string; label?: string }> | null>(null);

export const AgentSheetContext = createContext<Readonly<{
  open: boolean;
  modal: boolean;
  path: readonly { id: string; label?: string }[];
}> | null>(null);

type AgentLayer = Readonly<{ activePath?: readonly string[]; confirmationPending: boolean }>;
type ComponentAction = PageAgent["actions"][string];

let nextComponentId = 0;

export function useComponentAgent(kind: ComponentKind, read: ComponentAgent["read"], enabled = true) {
  const register = useContext(ComponentAgentContext);
  const sheet = useContext(AgentSheetContext);
  const dataView = useContext(DataViewAgentContext);
  const active = enabled && (sheet?.open ?? true);
  const reader = useRef(read);
  const instance = useRef<string>(undefined);
  const path = useRef<readonly string[] | undefined>(undefined);
  useLayoutEffect(() => {
    path.current = sheet?.path.map(({ id }) => id);
    reader.current = () => {
      const agent = read();
      if (!sheet && !dataView) return agent;
      return { ...agent, context: {
        ...agent.context,
        ...(sheet ? { sheetPath: sheet.path.map(({ id, label }) => ({ id, label: label ?? null })) } : {}),
        ...(dataView ? { dataView } : {}),
      } };
    };
  }, [read, sheet, dataView]);
  useLayoutEffect(() => {
    if (!register || !active) return;
    const controller = new AbortController();
    const id = (++nextComponentId).toString(36);
    instance.current = id;
    const unregister = register({
      id,
      kind,
      signal: controller.signal,
      get modalPath() { return path.current; },
      read: () => reader.current(),
    });
    return () => {
      instance.current = undefined;
      controller.abort();
      unregister();
    };
  }, [active, kind, register]);
  return instance;
}

function bindComponentAction(component: ComponentAgent, action: ComponentAction, layer?: AgentLayer): ComponentAction | undefined {
  const canMutate = !layer?.confirmationPending && (
    !layer?.activePath || layer.activePath.every((id, index) => component.modalPath?.[index] === id)
  );
  if (component.signal.aborted || (!canMutate && !action.readOnly)) return;
  return {
    ...action,
    async execute(args, signal, onStart) {
      if (component.signal.aborted) return { status: "unavailable" };
      const actionSignal = action.completesOnComponentClose ? signal : AbortSignal.any([signal, component.signal]);
      const result = await action.execute(args, actionSignal, onStart);
      if (component.signal.aborted) {
        if (!signal.aborted && result.status === "ok" && (
          action.completesOnComponentClose ||
          (!action.readOnly && !action.interfaceOnly && isTerminalOperationReceipt(result.output))
        )) return result;
        return { status: "unavailable" };
      }
      if (actionSignal.aborted && !(result.status === "ok" && result.followQuery !== undefined)) return { status: "unavailable" };
      return result;
    },
  };
}

export function readComponentAgentAction(component: ComponentAgent, name: string, layer?: AgentLayer): ComponentAction | undefined {
  if (component.signal.aborted) return;
  try {
    const { actions } = component.read();
    if (Object.hasOwn(actions, name)) return bindComponentAction(component, actions[name]!, layer);
  } catch {
    return undefined;
  }
}

export function mergeComponentAgents(
  page: PageAgent | undefined,
  components: Iterable<ComponentAgent>,
  instructions: string | undefined,
  layer?: AgentLayer,
  includeActions = true,
): PageAgent | undefined {
  const actions = includeActions ? { ...page?.actions } : {};
  if (includeActions && (layer?.activePath || layer?.confirmationPending)) {
    for (const [name, action] of Object.entries(actions)) {
      if (!action.readOnly) delete actions[name];
    }
  }
  const mounted: AssistantJsonObject[] = [];
  for (const component of components) {
    if (component.signal.aborted) continue;
    try {
      const agent = component.read();
      mounted.push({ ...agent.context, id: component.id, kind: component.kind });
      if (!includeActions) continue;
      const prefix = `${component.kind}.${component.id}.`;
      for (const [name, action] of Object.entries(agent.actions)) {
        const bound = bindComponentAction(component, action, layer);
        if (bound) actions[prefix + name] = bound;
      }
    } catch {
      continue;
    }
  }
  if (!page && !mounted.length && !instructions) return undefined;
  return {
    selection: page?.selection,
    context: {
      ...page?.context,
      ...(instructions ? { instructions } : {}),
      ...(mounted.length ? { components: mounted } : {}),
    },
    actions,
  };
}
