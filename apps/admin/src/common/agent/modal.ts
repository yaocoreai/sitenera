import { createContext, useCallback, useContext, useId, useLayoutEffect, useMemo, useRef, useState, type ContextType } from "react";
import { AgentSheetContext } from "./components.ts";

export type PanelCloseBlock = "form_busy" | "unsaved_form_draft" | "panel_has_child" | "panel_close_unavailable";
export type PanelCloseOptions = {
  preserveDraft?: boolean;
  blocked?: () => PanelCloseBlock | undefined;
  afterSave?: boolean;
};

type AgentModalScope = NonNullable<ContextType<typeof AgentSheetContext>> & Readonly<{
  requestClose: () => void;
  requestAgentClose?: () => PanelCloseBlock | undefined;
  registerCloseGuard?: (guard: () => PanelCloseBlock | undefined) => () => void;
  closeAfterSave?: boolean;
}>;

export const AgentModalRootContext = createContext<AgentModalScope | null>(null);

export type AssistantModalHost = Readonly<{
  id: string;
  path: readonly string[];
  element: HTMLElement;
  confirmation?: true;
  modeless?: true;
  requestClose?: () => void;
  requestAgentClose?: AgentModalScope["requestAgentClose"];
}>;

export const AssistantModalContext = createContext<Readonly<{
  register: (host: AssistantModalHost) => () => void;
  canAutoClose?: (id: string) => boolean;
  closePanel?: (id: string, signal: AbortSignal) => Promise<string | undefined>;
}> | null>(null);

export function useAgentModal(
  open: boolean | undefined,
  defaultOpen: boolean,
  onOpenChange: ((open: boolean) => void) | undefined,
  label: string | undefined,
  modal: boolean,
  agentClose?: PanelCloseOptions,
) {
  const parent = useContext(AgentSheetContext);
  const parentGuard = useContext(AgentModalRootContext)?.registerCloseGuard;
  const id = useId();
  const [internalOpen, setInternalOpen] = useState(defaultOpen);
  const controlled = open !== undefined;
  const visible = open ?? internalOpen;
  const active = visible && (parent?.open ?? true);
  const closeGuards = useRef(new Set<() => PanelCloseBlock | undefined>()).current;
  const changeRef = useRef({ controlled, onOpenChange, agentClose, active });
  useLayoutEffect(() => {
    changeRef.current = { controlled, onOpenChange, agentClose, active };
  }, [controlled, onOpenChange, agentClose, active]);
  const changeOpen = useCallback((next: boolean) => {
    const current = changeRef.current;
    if (!current.controlled) setInternalOpen(next);
    current.onOpenChange?.(next);
  }, []);
  const requestClose = useCallback(() => changeOpen(false), [changeOpen]);
  const registerCloseGuard = useCallback((guard: () => PanelCloseBlock | undefined) => {
    closeGuards.add(guard);
    return () => { closeGuards.delete(guard); };
  }, [closeGuards]);
  const requestAgentClose = useCallback(() => {
    const { agentClose: options, active } = changeRef.current;
    if (!active || !options) return "panel_close_unavailable";
    const blocked = options.blocked?.();
    if (blocked) return blocked;
    for (const guard of closeGuards) {
      const reason = guard();
      if (reason && !(reason === "unsaved_form_draft" && options.preserveDraft)) return reason;
    }
    requestClose();
  }, [closeGuards, requestClose]);
  const closeAfterSave = agentClose?.afterSave;
  useLayoutEffect(() => {
    if (visible) return parentGuard?.(() => "panel_has_child");
  }, [parentGuard, visible]);
  const scope = useMemo(() => ({
    open: active,
    modal,
    path: [...(parent?.path ?? []), { id, label }],
    requestClose,
    ...(agentClose ? { registerCloseGuard, requestAgentClose, closeAfterSave } : {}),
  }), [id, label, modal, parent, requestClose, Boolean(agentClose), registerCloseGuard, requestAgentClose, closeAfterSave, active]);

  return { scope, onOpenChange: changeOpen };
}

export function useAssistantModalHost(element: HTMLElement | null, confirmation?: true) {
  const context = useContext(AssistantModalContext);
  const scope = useContext(AgentSheetContext);
  const { requestClose, requestAgentClose } = useContext(AgentModalRootContext) ?? {};
  const open = scope?.open;
  const modal = scope?.modal;
  const pathKey = scope?.path.map(({ id }) => id).join("\0");
  const host = useMemo(() => {
    if (!element || !open || !pathKey || (!modal && !requestAgentClose)) return;
    const path = pathKey.split("\0");
    return { id: path[path.length - 1]!, path, element, confirmation, requestClose, requestAgentClose,
      ...(!modal ? { modeless: true as const } : {}) };
  }, [confirmation, element, requestClose, requestAgentClose, open, modal, pathKey]);
  const register = context?.register;
  useLayoutEffect(() => {
    if (host && register) return register(host);
  }, [host, register]);
}

export function activeAssistantModal(hosts: readonly AssistantModalHost[]) {
  return hosts.findLast((host) => !hosts.some((other) =>
    other.path.length > host.path.length && host.path.every((id, index) => id === other.path[index]),
  ));
}

type PanelStack = {
  hosts: readonly AssistantModalHost[];
  activeModal?: AssistantModalHost;
  confirmationPending: boolean;
};

type SubscribeToPanels = (listener: () => void) => () => void;

function topPanel({ activeModal, hosts }: PanelStack) {
  return activeAssistantModal(hosts.filter(({ modeless, path }) =>
    modeless && (!activeModal || activeModal.path.every((id, index) => path[index] === id)),
  )) ?? activeModal;
}

function waitForPanelClose(
  panel: AssistantModalHost,
  readStack: () => PanelStack,
  signal: AbortSignal,
  subscribe: SubscribeToPanels,
  remaining: ReadonlySet<AssistantModalHost>,
) {
  type StopReason = "cancelled" | "confirmation_pending" | "panel_changed" | "panel_stayed_open";
  return new Promise<StopReason | undefined>((resolve) => {
    const check = () => {
      const stack = readStack();
      const top = topPanel(stack);
      if (!stack.hosts.includes(panel)) finish();
      else if (signal.aborted) finish("cancelled");
      else if (stack.confirmationPending) finish("confirmation_pending");
      else if (top && top !== panel && !remaining.has(top)) finish("panel_changed");
    };
    const finish = (reason?: StopReason) => {
      unsubscribe();
      signal.removeEventListener("abort", check);
      clearTimeout(timeout);
      resolve(reason);
    };
    const unsubscribe = subscribe(check);
    const timeout = setTimeout(() => finish("panel_stayed_open"), 750);
    signal.addEventListener("abort", check, { once: true });
    check();
  });
}

async function requestPanelClose(
  panel: AssistantModalHost,
  readStack: () => PanelStack,
  signal: AbortSignal,
  subscribe: SubscribeToPanels,
  remaining: ReadonlySet<AssistantModalHost>,
) {
  if (!panel.requestAgentClose) return "panel_close_unavailable";
  const reason = panel.requestAgentClose();
  return reason ?? await waitForPanelClose(panel, readStack, signal, subscribe, remaining);
}

export async function closeAssistantPanel(
  id: string,
  readStack: () => PanelStack,
  signal: AbortSignal,
  subscribe: SubscribeToPanels,
) {
  const stack = readStack();
  if (signal.aborted) return "cancelled";
  if (stack.confirmationPending) return "confirmation_pending";
  const panel = topPanel(stack);
  if (panel?.id !== id) return "panel_changed";
  return requestPanelClose(panel, readStack, signal, subscribe, new Set(stack.hosts));
}

export async function closeAssistantPanels(readStack: () => PanelStack, signal: AbortSignal, subscribe: SubscribeToPanels) {
  const original = new Set(readStack().hosts);
  let closed = 0;
  for (;;) {
    const stack = readStack();
    if (signal.aborted) return { closed, reason: "cancelled" };
    if (stack.confirmationPending) return { closed, reason: "confirmation_pending" };
    const panel = topPanel(stack);
    if (!panel) return { closed };
    if (!original.delete(panel)) return { closed, reason: "panel_changed" };
    const closeBlocked = await requestPanelClose(panel, readStack, signal, subscribe, original);
    if (closeBlocked) return { closed, reason: closeBlocked };
    closed += 1;
  }
}
