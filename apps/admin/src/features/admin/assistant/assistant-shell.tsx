import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type FormEvent, type ReactNode } from "react";
import { ArrowUp, Copy, Maximize2, MessageSquare, Minimize2, Plus, RotateCcw, Square } from "lucide-react";
import { useBlocker } from "react-router";
import { z } from "zod";
import { toast } from "sonner";

import { aiApi, type AssistantBrowserToolResult, type AssistantChatInput } from "@admin/api/modules/ai";
import { MarkdownContent } from "@admin/common/editor/markdown/markdown-content";
import { msg, t } from "@admin/common/i18n";
import { AdminShell } from "@admin/common/shell/admin-shell";
import { PageDialog } from "@admin/common/shell/page-dialog";
import { resolveShellIdentity, type AdminShellViewModel } from "@admin/common/shell/shell";
import { Button } from "@admin/common/ui/button";
import { useConfirmDialog } from "@admin/common/ui/confirm-provider";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@admin/common/ui/empty";
import { Spinner } from "@admin/common/ui/spinner";
import { Textarea } from "@admin/common/ui/textarea";
import { copyTextToClipboard } from "@admin/common/utils/clipboard";
import { cn } from "@admin/common/utils/style";
import { AssistantActivity } from "./assistant-activity";
import { mountWindowAgent } from "./window-agent";
import { assistantMessageLimit, prepareAssistantHistory } from "./assistant-history";
import { AssistantLauncher, AssistantLayer, readAssistantDock, readAssistantOpen, storeAssistantOpen } from "./assistant-launcher";
import {
  applyAssistantConversationChange, compactAssistantConversationChanges, emptyAssistantConversation,
  forgetAssistantReset, matchesSavedAssistantMessage, readAssistantConversation, readPendingAssistantReset,
  rememberAssistantReset, subscribeAssistantConversation, updateAssistantConversation,
  type AssistantConversation, type AssistantConversationChange, type StoredConversationMessage,
} from "./assistant-conversation-storage";
import { assistantRetryDetails, finalizeAssistantTools, finishAssistantBrowserTool, finishAssistantStep, recordAssistantActionStart, startAssistantTool, type AssistantToolActivity } from "./assistant-tool-activity";
import { activeAssistantModal, AssistantModalContext, closeAssistantPanel, closeAssistantPanels, type AssistantModalHost } from "@admin/common/agent/modal";
import { definePageAction, PageAgentContext, type PageActionResult, type PageAgentRegistration } from "@admin/common/agent/runtime";
import { createOperationJournal, OperationJournalContext } from "@admin/common/agent/operations";
import { ComponentAgentContext, mergeComponentAgents, readComponentAgentAction, type ComponentAgent } from "@admin/common/agent/components";
import { createPageToolHandler, hasPageChanged, readAssistantPageSnapshot, readRegisteredPageAgent, type PageLocation } from "./browser-tool-result";
import { createUserInteractions, deliverUserInteractionReceipt } from "./user-interaction";
import { UserInteractionDialog } from "./user-interaction-dialog";

const historyRetryDelays = [2_000, 5_000, 15_000];

function browserHistoryIndex(): number | undefined {
  const index: unknown = window.history.state?.idx;
  return typeof index === "number" ? index : undefined;
}

type ConversationMessage = StoredConversationMessage & {
  context?: Pick<AssistantChatInput, "page" | "selection" | "pageContext">;
  location?: PageLocation;
  verifiedLocation?: PageLocation;
  mutationTools?: readonly AssistantToolActivity[];
};

type LiveConversation = Omit<AssistantConversation, "messages"> & { messages: readonly ConversationMessage[] };

type PendingReply = {
  user: ConversationMessage;
  reply: string;
  tools: readonly AssistantToolActivity[];
  retryIndex?: number;
  saving?: boolean;
};

type Props = Readonly<{
  model: AdminShellViewModel;
  layout?: "workspace";
  conversationKey?: string;
  page?: AssistantChatInput["page"];
  pageNavigation: { key: string; identity: string; search: string };
  pageInstructions?: string;
  children: ReactNode;
}>;

export function AdminAssistantShell({ model, layout, conversationKey, page, pageNavigation, pageInstructions, children }: Props) {
  const panelId = useId();
  const draftId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const newChatButton = useRef<HTMLButtonElement>(null);
  const restoreTrigger = useRef(false);
  const draftInput = useRef<HTMLTextAreaElement>(null);
  const stopButton = useRef<HTMLButtonElement>(null);
  const composerFocus = useRef<"draft" | "stop" | null>(null);
  const [launcherDock, setLauncherDock] = useState(readAssistantDock);
  const [open, setOpen] = useState(() => readAssistantOpen(conversationKey));
  const setChatOpen = useCallback((next: boolean) => {
    storeAssistantOpen(conversationKey, next);
    setOpen(next);
  }, [conversationKey]);
  const [windowExpanded, setWindowExpanded] = useState(false);
  const [resetConfirmation, setResetConfirmation] = useState<"opening" | "open" | null>(null);
  const confirmingReset = resetConfirmation !== null;
  const cancelReset = useCallback(() => {
    setResetConfirmation(null);
    requestAnimationFrame(() => newChatButton.current?.focus({ preventScroll: true }));
  }, []);
  const [modalHosts, setModalHosts] = useState<readonly AssistantModalHost[]>([]);
  const interactions = useMemo(createUserInteractions, [conversationKey, pageNavigation.key]);
  const interactionsRef = useRef(interactions);
  const userInteraction = useSyncExternalStore(interactions.subscribe, interactions.getSnapshot, interactions.getSnapshot);
  useLayoutEffect(() => {
    interactionsRef.current = interactions;
    return () => interactions.clear();
  }, [interactions]);
  const globalConfirmation = useConfirmDialog();
  const confirmation = activeAssistantModal(modalHosts.filter(({ confirmation }) => confirmation));
  const confirmationPending = confirmingReset || globalConfirmation.open || Boolean(confirmation || userInteraction);
  const activeModal = activeAssistantModal(modalHosts.filter(({ confirmation, modeless }) => !confirmation && !modeless));
  const assistantHost = (globalConfirmation.open ? globalConfirmation.element : null)
    ?? confirmation?.element ?? activeModal?.element ?? null;
  useLayoutEffect(() => {
    if (!open && restoreTrigger.current) {
      restoreTrigger.current = false;
      trigger.current?.focus({ preventScroll: true });
    }
  }, [open]);
  const closeChat = useCallback(() => {
    restoreTrigger.current = true;
    setResetConfirmation(null);
    setChatOpen(false);
  }, [setChatOpen]);
  const pageHistoryIndex = useRef<number | undefined>(undefined);
  useLayoutEffect(() => {
    pageHistoryIndex.current = browserHistoryIndex();
  }, [pageNavigation.key]);
  const closeOnBack = confirmingReset ? cancelReset : confirmationPending ? undefined : activeModal?.requestClose;
  const back = useBlocker(({ historyAction }) => {
    const index = browserHistoryIndex();
    return historyAction === "POP" && Boolean(closeOnBack) &&
      index !== undefined && pageHistoryIndex.current !== undefined && index < pageHistoryIndex.current;
  });
  useEffect(() => {
    if (back.state === "blocked") {
      back.reset();
      closeOnBack?.();
    }
  }, [back, closeOnBack]);
  const layerRef = useRef({ activeModal, confirmationPending, hosts: modalHosts });
  const panelStackListeners = useRef(new Set<() => void>()).current;
  useLayoutEffect(() => {
    layerRef.current = { activeModal, confirmationPending, hosts: modalHosts };
    for (const listener of panelStackListeners) listener();
  }, [activeModal, confirmationPending, modalHosts, panelStackListeners]);
  const subscribeToPanels = useCallback((listener: () => void) => {
    panelStackListeners.add(listener);
    return () => { panelStackListeners.delete(listener); };
  }, [panelStackListeners]);
  const closePanel = useCallback((id: string, signal: AbortSignal) =>
    closeAssistantPanel(id, () => layerRef.current, signal, subscribeToPanels), [subscribeToPanels]);
  const canAutoClose = useCallback((id: string) => {
    const layer = layerRef.current;
    return !layer.confirmationPending && (layer.activeModal ?? activeAssistantModal(layer.hosts))?.id === id;
  }, []);
  const [closeAllPanels] = useState(() => definePageAction({
    interfaceOnly: true,
    description: "Close open business panels from the top down. Stops at a confirmation, an unsaved draft, or a panel that cannot close. Rediscover tools afterward.",
    input: z.strictObject({ activeModalId: z.string().min(1).optional() }),
    run: async ({ activeModalId }, signal): Promise<PageActionResult> => {
      if (activeModalId !== layerRef.current.activeModal?.id) {
        return { status: "unavailable", output: { closed: 0, reason: "panel_changed" } };
      }
      const result = await closeAssistantPanels(() => layerRef.current, signal, subscribeToPanels);
      if (result.reason) return { status: "unavailable", output: { closed: result.closed, reason: result.reason } };
      return { status: "ok", output: { closed: result.closed } };
    },
  }));
  const registerModal = useCallback((host: AssistantModalHost) => {
    setModalHosts((current) => [...current, host]);
    return () => setModalHosts((current) => current.filter((item) => item !== host));
  }, []);
  const [draft, setDraft] = useState("");
  const [draftWraps, setDraftWraps] = useState(false);
  const [draftExpanded, setDraftExpanded] = useState(false);
  const measureDraft = useCallback((measure: HTMLDivElement | null) => {
    if (!measure) return;
    const observer = new ResizeObserver(([entry]) => {
      const lineHeight = Number.parseFloat(getComputedStyle(measure).lineHeight);
      setDraftWraps(entry.contentRect.height > lineHeight * 1.5);
    });
    observer.observe(measure);
    return () => observer.disconnect();
  }, []);
  const [transcript, setTranscript] = useState<LiveConversation>(emptyAssistantConversation);
  const [historyReady, setHistoryReady] = useState(!conversationKey);
  const [initialReset] = useState(() => readPendingAssistantReset(conversationKey));
  const pendingHistory = useRef<AssistantConversationChange<ConversationMessage>[]>(initialReset ? [initialReset] : []);
  const [hasPendingHistory, setHasPendingHistory] = useState(Boolean(initialReset));
  const [historyReadUnavailable, setHistoryReadUnavailable] = useState(false);
  const [retryingHistory, setRetryingHistory] = useState(false);
  const historyLoaded = useRef(!conversationKey);
  const warnedAboutHistory = useRef(false);
  const historyRead = useRef(0);
  const { messages } = transcript;
  const currentTranscript = useRef(transcript);
  const latestWrite = useRef<Promise<unknown> | null>(null);
  const storageChanged = useRef(false);
  const historyRetryRequested = useRef(false);
  const [pending, setPending] = useState<PendingReply | null>(null);
  const [clearing, setClearing] = useState(false);
  const [failure, setFailure] = useState<{ message: string; tools: readonly AssistantToolActivity[] } | null>(null);
  const active = useRef<AbortController | null>(null);
  const preserveInterrupted = useRef<((message: string) => boolean) | null>(null);
  const queueHistory = useCallback((changes: AssistantConversationChange<ConversationMessage>[]) => {
    pendingHistory.current = changes;
    setHasPendingHistory(changes.length > 0);
  }, []);
  const showTranscript = useCallback((next: LiveConversation) => {
    if (historyLoaded.current && currentTranscript.current.generation !== next.generation) interactionsRef.current.clear();
    currentTranscript.current = next;
    setTranscript(next);
  }, []);
  const syncTranscript = useCallback((saved: AssistantConversation, local?: LiveConversation) => {
    const current = currentTranscript.current;
    if (current.generation !== saved.generation) {
      active.current?.abort();
      active.current = null;
      preserveInterrupted.current = null;
      setPending(null);
      setFailure(null);
      showTranscript(saved);
      return;
    }
    const live = new Map((local ?? current).messages.map((entry) => [`${entry.turnId}:${entry.role}`, entry]));
    showTranscript({
      ...saved,
      messages: saved.messages.map((entry) => {
        const match = live.get(`${entry.turnId}:${entry.role}`);
        return match && matchesSavedAssistantMessage(match, entry) ? match : entry;
      }),
    });
  }, [showTranscript]);
  const refreshTranscript = useCallback(async function refreshTranscript(): Promise<void> {
    if (!conversationKey || latestWrite.current) return;
    const read = ++historyRead.current;
    const loading = !historyLoaded.current;
    const retryPending = historyRetryRequested.current && !active.current;
    if (retryPending) historyRetryRequested.current = false;
    const pending = loading && initialReset ? [initialReset] : retryPending ? pendingHistory.current : [];
    let restored: AssistantConversation | undefined;
    if (pending.length) {
      const write = updateAssistantConversation(conversationKey, pending);
      if (!loading) {
        latestWrite.current = write;
        setRetryingHistory(true);
      }
      restored = await write;
      if (!loading) {
        setRetryingHistory(false);
        if (latestWrite.current !== write) return;
        latestWrite.current = null;
      }
      if (read !== historyRead.current) return;
      if (restored) {
        const reset = pending.find((change) => change.type === "reset");
        if (reset) forgetAssistantReset(conversationKey, reset.generation);
        queueHistory([]);
        historyRetryRequested.current = false;
        warnedAboutHistory.current = false;
      } else if (!loading && historyRetryRequested.current) {
        return refreshTranscript();
      }
    }
    const snapshot = await readAssistantConversation(conversationKey);
    const { conversation, persistent } = !snapshot.persistent && restored
      ? { conversation: restored, persistent: true }
      : snapshot;
    if (read !== historyRead.current || latestWrite.current) return;
    setHistoryReadUnavailable(!persistent);
    if (!loading && !persistent) return;

    const reset = pendingHistory.current.find((change) => change.type === "reset");
    const resetSettled = persistent && reset && reset.previousGeneration !== conversation.generation;
    const queued = resetSettled ? pendingHistory.current.filter((change) => change.type !== "reset") : pendingHistory.current;
    const next = !persistent && loading && initialReset
      ? { generation: initialReset.generation, messages: [] }
      : queued.reduce(applyAssistantConversationChange<ConversationMessage>, conversation);
    if (active.current && next.generation === currentTranscript.current.generation) return;
    if (resetSettled) forgetAssistantReset(conversationKey, reset.generation);
    queueHistory(compactAssistantConversationChanges(queued, next));
    syncTranscript(next);
    historyLoaded.current = true;
    if (loading) setHistoryReady(true);
    storageChanged.current = false;
  }, [conversationKey, initialReset, queueHistory, syncTranscript]);

  useEffect(() => {
    if (!conversationKey) return;
    const refresh = (resume: boolean) => {
      storageChanged.current = true;
      if (resume) historyRetryRequested.current = true;
      void refreshTranscript();
    };
    const unsubscribe = subscribeAssistantConversation(conversationKey, () => refresh(false), () => refresh(true));
    void refreshTranscript();
    return () => {
      ++historyRead.current;
      unsubscribe();
    };
  }, [conversationKey, refreshTranscript]);

  const needsHistoryRetry = hasPendingHistory || historyReadUnavailable;
  useEffect(() => {
    if (!historyReady || !needsHistoryRetry || !conversationKey) return;
    let timer: ReturnType<typeof setTimeout>;
    let disposed = false;
    function schedule(attempt: number) {
      const delay = historyRetryDelays[attempt];
      if (disposed || delay === undefined) return;
      timer = setTimeout(async () => {
        if (document.visibilityState === "visible") {
          historyRetryRequested.current = true;
          if (!active.current && !latestWrite.current) await refreshTranscript();
        }
        schedule(attempt + 1);
      }, delay);
    }
    schedule(0);
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [conversationKey, historyReady, needsHistoryRetry, refreshTranscript]);

  function reconcileStorage() {
    if (storageChanged.current || historyRetryRequested.current) void refreshTranscript();
  }

  async function commitTranscript(change: AssistantConversationChange<ConversationMessage>) {
    ++historyRead.current;
    const local = change.type === "reset" ? { generation: change.generation, messages: [] }
      : applyAssistantConversationChange(currentTranscript.current, change);
    const changes = change.type === "reset" ? [change] : [...compactAssistantConversationChanges(pendingHistory.current, local), change];
    const write = conversationKey
      ? updateAssistantConversation(conversationKey, changes)
      : Promise.resolve(undefined);
    latestWrite.current = write;
    const saved = await write;
    if (latestWrite.current !== write) return;
    latestWrite.current = null;
    if (!saved) {
      showTranscript(local);
      if (conversationKey) {
        queueHistory(compactAssistantConversationChanges(changes, local));
        if (!warnedAboutHistory.current) {
          warnedAboutHistory.current = true;
          toast.warning(t("Chat history could not be saved in this browser."));
        }
      }
      reconcileStorage();
      return;
    }
    const reset = changes.find((candidate) => candidate.type === "reset");
    if (conversationKey && reset) forgetAssistantReset(conversationKey, reset.generation);
    queueHistory([]);
    setHistoryReadUnavailable(false);
    warnedAboutHistory.current = false;
    syncTranscript(saved, local);
    reconcileStorage();
  }
  const { key: pageScopeKey, identity: pageIdentity, search: pageSearch } = pageNavigation;
  const currentLocation = useRef<PageLocation>({
    key: pageScopeKey, page, signal: new AbortController().signal,
    navigation: { identity: pageIdentity, search: pageSearch, revision: 0 },
  });
  const operationJournal = useMemo(createOperationJournal, [pageIdentity, page?.view]);
  const pageAgent = useRef<PageAgentRegistration | null>(null);
  const registerPageAgent = useCallback((registration: PageAgentRegistration) => {
    pageAgent.current = registration;
    return () => {
      if (pageAgent.current === registration) pageAgent.current = null;
    };
  }, []);
  const components = useRef(new Map<string, ComponentAgent>());
  const mutationInProgress = useRef(false);
  const acquireMutation = useCallback(() => {
    if (mutationInProgress.current || interactionsRef.current.getSnapshot()) return undefined;
    mutationInProgress.current = true;
    return () => { mutationInProgress.current = false; };
  }, []);
  const instructions = useRef(pageInstructions);
  const combinedAgent = useRef<{
    primary: PageAgentRegistration | null;
    routeSignal: AbortSignal;
    layer: typeof layerRef.current;
    journal: typeof operationJournal;
    interactions: typeof interactions;
    registration: PageAgentRegistration;
  } | null>(null);

  function getCombinedRegistration() {
    const primary = pageAgent.current;
    const routeSignal = currentLocation.current.signal;
    const layer = layerRef.current;
    const cached = combinedAgent.current;
    if (cached?.primary === primary && cached.routeSignal === routeSignal && cached.layer === layer &&
        cached.journal === operationJournal && cached.interactions === interactions) return cached.registration;
    const executionLayer = { activePath: layer.activeModal?.path, confirmationPending: layer.confirmationPending };
    const interactionActions = {
      readUserInteraction: interactions.actions.readUserInteraction,
      ...(!executionLayer.confirmationPending ? { requestUserInteraction: interactions.actions.requestUserInteraction } : {}),
    };
    function read(current: NonNullable<PageLocation["page"]>, includeActions: boolean) {
      const agent = mergeComponentAgents(
        readRegisteredPageAgent(primary, current),
        components.current.values(),
        instructions.current,
        executionLayer,
        includeActions,
      );
      return {
        selection: agent?.selection,
        context: layer.activeModal || layer.confirmationPending ? {
          ...agent?.context,
          ...(layer.activeModal ? { activeModal: { id: layer.activeModal.id, path: layer.activeModal.path } } : {}),
          ...(layer.confirmationPending ? { confirmationPending: true } : {}),
        } : agent?.context ?? {},
        actions: includeActions ? { ...agent?.actions, readOperation: operationJournal.lookup, closeAllPanels, ...interactionActions } : {},
      };
    }
    const registration: PageAgentRegistration = {
      signal: primary?.signal ?? routeSignal,
      read: (current) => read(current, true),
      readSnapshot: (current) => read(current, false),
      readAction: (current, name) => {
        if (name === "readOperation") return operationJournal.lookup;
        if (name === "closeAllPanels") return closeAllPanels;
        if (name === "readUserInteraction") return interactionActions.readUserInteraction;
        if (name === "requestUserInteraction") return interactionActions.requestUserInteraction;
        const match = /^([^.]+)\.([^.]+)\.(.+)$/.exec(name);
        const component = match && components.current.get(match[2]!);
        if (component && component.kind === match?.[1]) {
          const action = readComponentAgentAction(component, match[3]!, executionLayer);
          if (action) return action;
        }
        const pageActions = readRegisteredPageAgent(primary, current)?.actions;
        const action = pageActions && Object.hasOwn(pageActions, name) ? pageActions[name] : undefined;
        return action && (action.readOnly || (!executionLayer.activePath && !executionLayer.confirmationPending)) ? action : undefined;
      },
    };
    combinedAgent.current = { primary, routeSignal, layer, journal: operationJournal, interactions, registration };
    return registration;
  }

  const bridgeRegistration = useRef(getCombinedRegistration);
  useLayoutEffect(() => {
    bridgeRegistration.current = getCombinedRegistration;
  });

  useLayoutEffect(() => {
    if (!conversationKey) return;
    return mountWindowAgent(
      () => currentLocation.current,
      () => bridgeRegistration.current(),
      acquireMutation,
      subscribeToPanels,
    );
  }, [conversationKey, acquireMutation, subscribeToPanels]);

  const registerComponent = useCallback((component: ComponentAgent) => {
    components.current.set(component.id, component);
    return () => {
      if (components.current.get(component.id) === component) components.current.delete(component.id);
    };
  }, []);
  useLayoutEffect(() => {
    instructions.current = pageInstructions;
  }, [pageInstructions]);
  const scroll = useRef<HTMLDivElement>(null);
  const scrollPosition = useRef(0);
  const stickToBottom = useRef(true);
  const attachScroll = useCallback((node: HTMLDivElement | null) => {
    scroll.current = node;
    if (node) node.scrollTop = stickToBottom.current ? node.scrollHeight : scrollPosition.current;
  }, []);
  const followLatest = useCallback(() => {
    const node = scroll.current;
    if (node && stickToBottom.current) node.scrollTop = node.scrollHeight;
  }, []);
  const observeConversation = useCallback((node: HTMLDivElement | null) => {
    if (!node) return;
    const observer = new ResizeObserver(followLatest);
    observer.observe(node);
    return () => observer.disconnect();
  }, [followLatest]);
  const title = t("Admin assistant");

  useLayoutEffect(() => {
    const lifetime = new AbortController();
    currentLocation.current = {
      ...currentLocation.current,
      key: pageScopeKey,
      signal: lifetime.signal,
      navigation: {
        identity: pageIdentity,
        search: pageSearch,
        revision: (currentLocation.current.navigation?.revision ?? 0) + 1,
      },
    };
    return () => lifetime.abort();
  }, [pageIdentity, pageScopeKey, pageSearch]);
  useLayoutEffect(() => {
    currentLocation.current = { ...currentLocation.current, page };
  }, [page]);
  useLayoutEffect(() => {
    const focus = composerFocus.current;
    if (!focus || clearing) return;
    composerFocus.current = null;
    if (!open || (focus === "stop") !== Boolean(pending)) return;
    (focus === "stop" ? stopButton : draftInput).current?.focus({ preventScroll: true });
  }, [activeModal, clearing, open, pending]);
  const multiline = draftExpanded || (draft.length > 0 && draftWraps);
  const actionRow = multiline ? "row-start-2" : "row-start-1";
  const resizeLabel = draftExpanded ? t("Collapse message input") : t("Expand message input");
  let conversation = messages;
  if (pending) {
    const reply = { role: "assistant" as const, turnId: pending.user.turnId, content: pending.reply, tools: pending.tools };
    conversation = pending.retryIndex === undefined
      ? [...messages, pending.user, reply]
      : messages.with(pending.retryIndex, reply);
  }

  useEffect(() => () => active.current?.abort(), []);
  useLayoutEffect(() => {
    if (open) followLatest();
  }, [draftExpanded, followLatest, messages, multiline, open, pending]);

  useLayoutEffect(() => {
    if (resetConfirmation !== "opening") return;
    const cancelOpeningDialog = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      if (!event.isComposing) cancelReset();
    };
    window.addEventListener("keydown", cancelOpeningDialog, true);
    return () => window.removeEventListener("keydown", cancelOpeningDialog, true);
  }, [cancelReset, resetConfirmation]);

  function reset() {
    if (!confirmingReset || clearing) return;
    setResetConfirmation(null);
    interactionsRef.current.clear();
    active.current?.abort();
    active.current = null;
    preserveInterrupted.current = null;
    composerFocus.current = "draft";
    setClearing(true);
    const previousReset = pendingHistory.current.find((change) => change.type === "reset");
    const reset = {
      type: "reset" as const, generation: crypto.randomUUID(),
      previousGeneration: previousReset?.previousGeneration ?? currentTranscript.current.generation,
    };
    if (conversationKey) rememberAssistantReset(conversationKey, reset);
    void commitTranscript(reset).finally(() => setClearing(false));
    setPending(null);
    setDraft("");
    setDraftExpanded(false);
    setFailure(null);
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    event.stopPropagation();
    const question = draft.trim();
    if (!question || !historyReady || active.current || latestWrite.current) return;
    if (document.activeElement === draftInput.current) composerFocus.current = "stop";
    const snapshot = readAssistantPageSnapshot(page, getCombinedRegistration());
    setDraft("");
    setDraftExpanded(false);
    void send({ role: "user", turnId: crypto.randomUUID(), content: question, context: { page, ...snapshot }, location: currentLocation.current });
  }

  function retry(index: number) {
    const user = messages[index - 1];
    if (!active.current && !latestWrite.current && user?.role === "user" && user.location) void send(user, index);
  }

  async function send(user: ConversationMessage, retryIndex?: number) {
    const previousReply = retryIndex === undefined ? undefined : messages[retryIndex];
    const verifiedLocation = previousReply?.verifiedLocation;
    const current = currentLocation.current;
    const snapshot = verifiedLocation && !hasPageChanged(verifiedLocation, current)
      ? { page: current.page, ...readAssistantPageSnapshot(current.page, getCombinedRegistration()) }
      : user.context;
    const { page, selection, pageContext } = snapshot ?? {};
    const { generation } = currentTranscript.current;
    const controller = new AbortController();
    active.current = controller;
    const mutationCalls = new Set<string>();
    const previousMutationTools = previousReply?.mutationTools ?? [];
    const originalLocation = verifiedLocation ?? user.location ?? current;
    const liveBrowserTools = !hasPageChanged(originalLocation, current);
    const handlePageTool = createPageToolHandler(originalLocation,
      () => currentLocation.current, getCombinedRegistration, controller.signal, retryIndex === undefined,
      (callId, effect) => {
        if (effect !== "read") mutationCalls.add(callId);
        updateTools(recordAssistantActionStart(tools, callId, effect));
      }, acquireMutation, subscribeToPanels);
    const browserCalls = new Set<string>();
    let tools: readonly AssistantToolActivity[] = [];
    setFailure(null);
    setPending({ user, reply: "", tools: previousMutationTools, retryIndex });
    stickToBottom.current = retryIndex === undefined || retryIndex === messages.length - 1;

    function saveReply(reply: Pick<ConversationMessage, "content" | "incomplete" | "interrupted">) {
      const finalizedTools = finalizeAssistantTools(tools);
      const mutationTools = retryIndex === undefined
        ? finalizedTools.filter(({ browserCallId }) => browserCallId && mutationCalls.has(browserCallId))
        : previousMutationTools;
      const message: ConversationMessage = {
        role: "assistant", turnId: user.turnId, ...reply, tools: [...previousMutationTools, ...finalizedTools], mutationTools,
        verifiedLocation: verifiedLocation ?? handlePageTool.getVerifiedLocation(),
      };
      return commitTranscript(retryIndex === undefined
        ? { type: "append", generation, user, reply: message }
        : { type: "replace", generation, reply: message });
    }

    preserveInterrupted.current = (message) => {
      if (retryIndex !== undefined || mutationCalls.size === 0) return false;
      void saveReply({ content: "", interrupted: message });
      return true;
    };

    function updateTools(next: readonly AssistantToolActivity[]) {
      tools = next;
      setPending((current) => current ? { ...current, tools: [...previousMutationTools, ...next] } : null);
    }

    try {
      let replyWrite: Promise<void> | undefined;
      const previous = retryIndex === undefined ? messages : messages.slice(0, retryIndex - 1);
      await aiApi.streamAssistant({
        messages: [...prepareAssistantHistory(previous), { role: user.role, content: user.content }],
        page, selection, pageContext, liveBrowserTools,
        ...(retryIndex === undefined ? {} : { retry: assistantRetryDetails(previousMutationTools) }),
      }, controller.signal, (event) => {
        if (controller.signal.aborted) return;
        switch (event.type) {
          case "text":
            setPending((current) => current ? { ...current, reply: current.reply + event.text } : null);
            break;
          case "tool-start":
            updateTools(startAssistantTool(tools, event.name, undefined, event.toolCallId));
            break;
          case "step":
            if (event.step.calls.length) updateTools(finishAssistantStep(tools, event.step));
            break;
          case "reference":
            updateTools([
              ...tools,
              { name: "admin_assistant_index", status: event.index ? "finished" : "unavailable", stepFinished: true, guideIssue: event.indexIssue },
              ...(event.currentGuide === undefined ? [] : [{
                name: "admin_assistant_guide",
                status: event.currentGuide ? "finished" as const : "unavailable" as const,
                stepFinished: true,
                guideIssue: event.currentGuideIssue,
              }]),
            ]);
            break;
          case "client-tool": {
            if (browserCalls.has(event.callId)) break;
            browserCalls.add(event.callId);
            const action = event.request?.op === "execute" ? event.request.action : undefined;
            updateTools(startAssistantTool(tools, `admin_assistant_${event.name}`, event.callId, event.toolCallId, action));
            const interactionStore = interactionsRef.current;
            const pageSignal = currentLocation.current.signal;
            const result: Promise<AssistantBrowserToolResult> = event.name === "context"
              ? handlePageTool(event).catch(() => ({ callId: event.callId, kind: event.name, status: "failed" as const }))
              : Promise.resolve(handlePageTool.readPageOrSelection(event, (current) => readRegisteredPageAgent(pageAgent.current, current)?.selection));
            void result.then(async (outcome) => {
              if (controller.signal.aborted) return;
              const interaction = outcome.output;
              let interactionExpiresAt: number | undefined;
              if (action === "requestUserInteraction" && outcome.status === "awaiting_confirmation" &&
                  interaction && typeof interaction === "object" && "interactionId" in interaction &&
                  typeof interaction.interactionId === "string" && event.expiresAt) {
                const receipt = await interactionStore.waitForReceipt(interaction.interactionId, AbortSignal.any([
                  controller.signal, pageSignal, AbortSignal.timeout(Math.max(0, event.expiresAt - Date.now())),
                ]));
                if (controller.signal.aborted) return;
                interactionExpiresAt = event.expiresAt;
                outcome = { callId: outcome.callId, kind: outcome.kind, status: receipt.status, output: receipt.output,
                  ...(receipt.status === "ok" ? { page: outcome.page } : {}) };
              }
              const output = "output" in outcome ? outcome.output : undefined;
              updateTools(finishAssistantBrowserTool(tools, event.callId, outcome.status, output, "pending"));
              const receipt = interactionExpiresAt === undefined
                ? await aiApi.submitAssistantTool(outcome, controller.signal).catch(() => undefined)
                : await deliverUserInteractionReceipt(outcome, interactionExpiresAt, controller.signal, aiApi.submitAssistantTool);
              if (active.current === controller && !controller.signal.aborted) {
                updateTools(finishAssistantBrowserTool(tools, event.callId, outcome.status, output,
                  receipt?.accepted === true ? "accepted" : "unconfirmed"));
              }
            }).catch(() => {});
            break;
          }
          case "done": {
            if (!event.output.trim()) throw new Error(msg("The assistant did not return a complete reply."));
            preserveInterrupted.current = null;
            setPending((current) => current ? { ...current, reply: event.output, saving: true } : null);
            replyWrite = saveReply({ content: event.output, incomplete: event.incomplete });
            break;
          }
          case "error":
            throw new Error(event.message);
        }
      });
      if (replyWrite) await replyWrite;
      else if (!controller.signal.aborted) throw new Error(msg("The assistant did not return a complete reply."));
    } catch (error) {
      if (!controller.signal.aborted) {
        const message = error instanceof Error ? error.message : msg("The assistant request failed.");
        if (!preserveInterrupted.current?.(message)) {
          setFailure({ message, tools: finalizeAssistantTools(tools) });
          if (retryIndex === undefined) setDraft(user.content);
        }
      }
    } finally {
      controller.abort();
      if (active.current === controller) {
        active.current = null;
        preserveInterrupted.current = null;
        if (document.activeElement === stopButton.current) composerFocus.current = "draft";
        setPending(null);
        reconcileStorage();
      }
    }
  }

  function stop(restoreFocus: boolean) {
    if (latestWrite.current) return;
    const preserved = preserveInterrupted.current?.(msg("The reply was stopped."));
    active.current?.abort();
    active.current = null;
    preserveInterrupted.current = null;
    if (!preserved && pending && pending.retryIndex === undefined) setDraft(pending.user.content);
    if (restoreFocus) composerFocus.current = "draft";
    setPending(null);
    reconcileStorage();
  }

  const panel = (
      <div inert={confirmingReset} className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <div ref={attachScroll} role="log" aria-label={t("Conversation")} className="flex min-h-0 flex-1 flex-col gap-2 overflow-auto px-3 py-6" style={{ overflowAnchor: "none" }}
          onScroll={(event) => {
            const { scrollHeight, scrollTop, clientHeight } = event.currentTarget;
            scrollPosition.current = scrollTop;
            stickToBottom.current = scrollHeight - scrollTop - clientHeight < 48;
          }}>
          <div ref={observeConversation} className="grid min-w-0 shrink-0 grid-cols-1 gap-3">
            {!messages.length && !pending && (
              <Empty className="p-2 md:p-3">
                <EmptyHeader>
                  <EmptyMedia variant="icon"><MessageSquare aria-hidden="true" /></EmptyMedia>
                  <EmptyTitle>{title}</EmptyTitle>
                  <EmptyDescription>{t("Ask about the current page or a management task.")}</EmptyDescription>
                </EmptyHeader>
              </Empty>
            )}
            {conversation.map((message, index) => (
              <ChatMessage key={`${message.turnId}:${message.role}`} {...message}
                streaming={pending !== null && index === (pending.retryIndex ?? conversation.length - 1)}
                saving={pending?.saving === true && index === (pending.retryIndex ?? conversation.length - 1)}
                onRetry={!clearing && pending === null && messages[index - 1]?.location ? () => retry(index) : undefined} />
            ))}
          </div>
        </div>
        <div className="relative flex flex-col gap-2 border-t bg-background p-3 before:pointer-events-none before:absolute before:inset-x-0 before:bottom-full before:h-6 before:bg-linear-to-b before:from-background/0 before:to-background">
          {failure && (
            <div>
              <p role="alert" className="wrap-break-word text-xs text-destructive">{t(failure.message)}</p>
              {failure.tools.length > 0 && <AssistantActivity tools={failure.tools} streaming={false} replying={false} />}
            </div>
          )}
          <form className={cn(
            "relative grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center rounded-l-2xl rounded-r-[25px] border border-input bg-background p-1.5 shadow-xs focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50",
            multiline && "gap-y-1 rounded-tr-2xl",
          )}
            onSubmit={(event) => {
              event.stopPropagation();
              void submit(event);
            }}>
            <div aria-hidden="true" className="invisible absolute inset-x-0 top-0 col-start-1 col-end-2 row-start-1 h-0 overflow-hidden">
              <div ref={measureDraft} className="wrap-break-word whitespace-pre-wrap px-1 text-base leading-6 md:text-sm">
                {draft + "\u200b"}
              </div>
            </div>
            <Textarea ref={draftInput} id={draftId} aria-label={t("Message")} placeholder={msg("Ask a question…")} value={draft} rows={1} maxLength={assistantMessageLimit}
              className={cn(
                "row-start-1 min-w-0 resize-none overflow-y-auto rounded-lg border-0 bg-transparent leading-6 shadow-none focus-visible:ring-0 dark:bg-transparent",
                multiline
                  ? "col-span-full col-start-1 max-h-[min(10rem,calc(var(--visible-viewport-height,100dvh)*0.35))] min-h-16 py-2 pr-9"
                  : "col-start-1 h-9 min-h-0 px-2 py-1.5",
                draftExpanded && "h-[min(20rem,calc(var(--visible-viewport-height,100dvh)*0.55))] max-h-[min(20rem,calc(var(--visible-viewport-height,100dvh)*0.55))] min-h-0",
              )}
              disabled={Boolean(pending) || clearing}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing || event.defaultPrevented) return;
                event.preventDefault();
                event.currentTarget.form?.requestSubmit();
              }} />
            {multiline && (
              <Button type="button" variant="ghost" size="icon-sm" className="absolute top-2 right-2 rounded-lg text-muted-foreground"
                aria-label={resizeLabel} title={resizeLabel} aria-controls={draftId} aria-expanded={draftExpanded}
                onClick={() => setDraftExpanded((current) => !current)}>
                {draftExpanded ? <Minimize2 /> : <Maximize2 />}
              </Button>
            )}
            {pending ? (
              <Button key="stop" ref={stopButton} type="button" size="icon" className={cn("col-start-2 rounded-full", actionRow)}
                aria-label={pending.saving ? t("Saving reply…") : t("Stop response")}
                title={pending.saving ? t("Saving reply…") : t("Stop response")} disabled={pending.saving}
                onClick={(event) => stop(event.detail === 0)}>
                {pending.saving ? <Spinner className="size-4" /> : <Square className="size-4 fill-current" />}
              </Button>
            ) : (
              <Button key="send" type="submit" size="icon" className={cn("col-start-2 rounded-full", actionRow)}
                aria-label={t("Send message")} title={t("Send message")} disabled={!historyReady || retryingHistory || clearing || !draft.trim()}
                onClick={(event) => {
                  if (event.detail === 0) composerFocus.current = "stop";
                }}>
                <ArrowUp className="size-5" />
              </Button>
            )}
          </form>
        </div>
      </div>
  );
  const launcher = (
    <AssistantLauncher
      label={title}
      dock={launcherDock}
      onDockChange={setLauncherDock}
      buttonRef={trigger}
      expanded={windowExpanded}
      onToggleExpanded={() => setWindowExpanded((current) => !current)}
      onOpen={() => {
        composerFocus.current = pending ? "stop" : "draft";
        setChatOpen(true);
      }}
      popup={{
        open, id: panelId, closeLabel: t("Close chat"), onClose: closeChat, content: panel,
        identity: resolveShellIdentity(model), mark: model.mark,
        headerAction: (
          <Button
            ref={newChatButton}
            type="button"
            variant="ghost"
            size="icon-sm"
            className="shrink-0 rounded-lg hover:bg-primary-foreground/15 hover:text-primary-foreground"
            aria-label={t("New chat")}
            title={t("New chat")}
            disabled={!historyReady || confirmingReset || clearing || !messages.length && !pending && !draft && !failure}
            onClick={() => setResetConfirmation("opening")}
          >
            <Plus className="size-5" />
          </Button>
        ),
      }}
    />
  );

  const assistant = (
    <AssistantLayer host={assistantHost}>
      {(container) => (
        <>
          {launcher}
          <PageDialog
            open={confirmingReset}
            onOpenChange={(next) => { if (!next) cancelReset(); }}
            onOpenAutoFocus={() => {
              requestAnimationFrame(() => setResetConfirmation((current) => current === "opening" ? "open" : current));
            }}
            onCloseAutoFocus={(event) => event.preventDefault()}
            portalContainer={container}
            title={msg("Start a new chat?")}
            description={msg("This clears the current messages and draft.")}
            footer={(
              <>
                <Button type="button" variant="outline" onClick={cancelReset}>{t("Cancel")}</Button>
                <Button type="button" onClick={reset}>{t("New chat")}</Button>
              </>
            )}
          />
        </>
      )}
    </AssistantLayer>
  );

  const content = (
    <AssistantModalContext.Provider value={{ register: registerModal, canAutoClose, closePanel }}>
      <PageAgentContext.Provider value={registerPageAgent}>
        <ComponentAgentContext.Provider value={registerComponent}>
          <OperationJournalContext.Provider value={operationJournal}>{children}</OperationJournalContext.Provider>
        </ComponentAgentContext.Provider>
      </PageAgentContext.Provider>
      {userInteraction && <UserInteractionDialog key={userInteraction.id} request={userInteraction}
        cancel={interactions.cancel} complete={interactions.complete} />}
    </AssistantModalContext.Provider>
  );

  return (
    <>
      {layout === "workspace" ? content : <AdminShell model={model}>{content}</AdminShell>}
      {assistant}
    </>
  );
}

function ChatMessage({ role, content, tools, incomplete, interrupted, streaming, saving, onRetry }: ConversationMessage & {
  streaming: boolean;
  saving: boolean;
  onRetry?: () => void;
}) {
  const user = role === "user";
  const activityTrigger = useRef<HTMLButtonElement>(null);
  return (
    <article className={cn("w-full min-w-0 text-sm leading-relaxed", user ? "flex justify-end" : "grid grid-cols-1 gap-1.5")} data-role={role}>
      <span className="sr-only">{user ? t("You") : t("Admin assistant")}</span>
      {user ? (
        <div className="w-fit min-w-0 max-w-[80%] rounded-xl rounded-tr-none bg-sidebar-accent px-3 py-2 wrap-break-word whitespace-pre-wrap text-sidebar-accent-foreground">
          {content}
        </div>
      ) : (
        <>
          <AssistantActivity tools={tools ?? []} streaming={streaming} replying={Boolean(content)} saving={saving} incomplete={incomplete} triggerRef={activityTrigger} actions={!streaming && (
            <>
              {content && <Button type="button" variant="ghost" size="icon-xs" aria-label={t("Copy reply")} title={t("Copy reply")}
                onClick={(event) => {
                  const button = event.currentTarget;
                  const copying = copyTextToClipboard(content, button.parentElement ?? undefined);
                  button.focus({ preventScroll: true });
                  void copying.then(
                    () => toast.success(t("Copied to clipboard")),
                    () => toast.error(t("Could not copy the reply.")),
                  );
                }}>
                <Copy />
              </Button>}
              <Button type="button" variant="ghost" size="icon-xs" aria-label={t("Retry reply")} title={t("Retry reply")}
                onClick={(event) => {
                  if (event.detail === 0) activityTrigger.current?.focus({ preventScroll: true });
                  onRetry?.();
                }} disabled={!onRetry}>
                <RotateCcw />
              </Button>
            </>
          )} />
          {interrupted && <div role="alert" className="text-xs text-muted-foreground">
            <p>{t(interrupted)}</p>
            <p>{t("A page action started before the reply was interrupted. Check its result before asking to run it again.")}</p>
          </div>}
          {incomplete && <p role="status" className="text-xs text-muted-foreground">{t("The reply reached the output limit and is incomplete.")}</p>}
          {content && <MarkdownContent value={content} className="markdown-content-compact" diagrams={!streaming && !incomplete} />}
        </>
      )}
    </article>
  );
}
