import { useEffect, useRef, useState, type SetStateAction } from "react";
import { cmsEventId, emitCmsEvent } from "@platform/theme/cms-client.ts";
import { chatBrowserSessionLifetime, readChatBrowserSession, writeChatBrowserSession, type ChatBrowserSession } from "./browser-session.ts";

/** Props for a chat window. A theme renders its own UI and drives it with `useChatSession`. */
export type ChatWindowProps = {
  locale: string;
  title: string;
  description?: string;
  openLabel: string;
  closeLabel: string;
  sendLabel: string;
  placeholder: string;
  pendingLabel: string;
  errorLabel?: string;
  launcherIcon: string;
  closeIcon: string;
  avatar: string;
  preview?: boolean;
  previewTicket?: string;
  previewPath?: string;
  previewLimit?: number;
  previewMaxWidth?: number;
  panelSide?: "auto" | "left" | "right";
  obstacleSelector?: string;
};

export type ChatChoiceOption = { label: string };
export type ChatFormField = { label: string; type: string; placeholder?: string; options: ChatChoiceOption[] };
export type ChatPublicReach =
  | { type: "link"; url: string; target: "_self" | "_blank"; detail: string; text?: string }
  | { type: "method"; text: string };

export type ChatCard =
  | { id: string; type: "text"; text: string }
  | { id: string; type: "image"; image: string; alt: string; url?: string }
  | { id: string; type: "file"; image: string; alt: string; source: { kind: "url"; url: string }; label: string; assetType: any }
  | { id: string; type: "link"; url: string; target: "_self" | "_blank"; assetId: string; alt: string; description: string }
  | { id: string; type: "rich"; assetId: string; title: string; description: string; url: string; target: "_self" | "_blank"; alt: string }
  | { id: string; type: "social"; kind: string; assetId: string; alt: string; title: string; description: string; reach: ChatPublicReach }
  | { id: string; type: "choice"; text: string; prompt?: string; selection?: "multiple"; submit?: string; options: ChatChoiceOption[]; selected?: string | readonly string[]; closed?: boolean }
  | { id: string; type: "form"; text: string; prompt?: string; submit?: string; fields: ChatFormField[]; submitted?: boolean; answers?: { label: string; value: string }[]; closed?: boolean };

export type ChatStep = { name: string; running: boolean; failed?: boolean };
type ReplyActivity = { role: "assistant"; kind: "thought"; phase: "waiting" | "writing" | "complete" | "failed"; steps: ChatStep[] };

export type ChatMessage =
  | { role: "user" | "assistant"; kind: "text"; text: string; at: string; turnId?: string }
  | { role: "assistant"; kind: "card"; card: ChatCard; recordId?: string; turnId?: string }
  | ReplyActivity;

export type ChatOption = { id: string; title: string };

type Transcript = { id?: string; turnId?: string; role: "user" | "assistant"; kind: "text" | "card"; text: string; card?: ChatCard; createdAt?: string };

export function useChatSession(input: { locale: string; pendingLabel?: string; errorLabel?: string; preview?: boolean; previewTicket?: string; previewPath?: string }) {
  const { locale, errorLabel = "Chat could not complete the request. Please try again.", preview, previewTicket, previewPath } = input;
  const requestHeaders = {
    "content-type": "application/json",
    ...(preview ? { "x-chat-preview-ticket": previewTicket ?? "" } : {}),
  };
  const post = (path: string, body: unknown) => postChat(path, body, requestHeaders);
  const [open, setPanelOpen] = useState(false);
  const [ticket, setTicket] = useState("");
  const [options, setOptions] = useState<ChatOption[]>([]);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  const [welcomeSeen, setWelcomeSeen] = useState(false);
  const [expiresAt, setExpiresAt] = useState(0);
  const browserSession = useRef<ChatBrowserSession | undefined>(undefined);
  const browserSessionRead = useRef(false);
  const appending = useRef(false);
  const turnFailed = useRef(false);
  const openInFlight = useRef<Promise<"opened" | "disabled" | "failed"> | null>(null);
  const skipGreeting = useRef(false);
  const loaded = useRef(false);
  const omitGreeting = useRef(false);
  const starting = useRef<Promise<string> | null>(null);
  const committed = useRef<ChatMessage[] | null>(null);

  useEffect(() => {
    if (!preview && !browserSessionRead.current) {
      browserSessionRead.current = true;
      const saved = readChatBrowserSession();
      browserSession.current = saved;
      setWelcomeSeen(saved?.welcomeSeen ?? false);
      setExpiresAt(saved?.expiresAt ?? 0);
    }
    if (ticket) return;
    // A finished preview is not fetched again. A failed one stays unloaded so the next open retries.
    if (loaded.current && !skipGreeting.current) return;
    const saved = browserSession.current?.ticket ?? "";
    const greet = !skipGreeting.current && !omitGreeting.current;
    skipGreeting.current = false;
    setConnecting(true);
    void openTicket(saved, greet).then((outcome) => {
      setConnecting(false);
      if (outcome === "failed") setError(errorLabel);
    });
  }, [open, ticket]);

  useEffect(() => {
    if (preview || !expiresAt || pending || connecting) return;
    function expire() {
      if (!document.hidden && browserSession.current?.expiresAt === expiresAt && browserSessionExpired()) {
        void resetExpiredBrowserSession();
      }
    }
    const timeout = window.setTimeout(expire, Math.max(0, expiresAt - Date.now()));
    document.addEventListener("visibilitychange", expire);
    window.addEventListener("pageshow", expire);
    return () => {
      window.clearTimeout(timeout);
      document.removeEventListener("visibilitychange", expire);
      window.removeEventListener("pageshow", expire);
    };
  }, [expiresAt, pending, connecting]);

  function browserSessionExpired() {
    const saved = browserSession.current;
    return !preview && saved !== undefined && Date.now() >= saved.expiresAt;
  }

  async function resetExpiredBrowserSession() {
    rememberBrowserSession();
    setWelcomeSeen(false);
    committed.current = null;
    omitGreeting.current = false;
    skipGreeting.current = false;
    setTicket("");
    setOptions([]);
    setMessages([]);
    setReady(false);
    setError("");
    setConnecting(true);
    const outcome = await openTicket("");
    setConnecting(false);
    if (outcome === "failed") setError(errorLabel);
    return outcome;
  }

  function setOpen(next: SetStateAction<boolean>) {
    if (next !== false && !pending && !connecting && browserSessionExpired()) {
      void resetExpiredBrowserSession();
    }
    setPanelOpen(next);
  }

  function rememberBrowserSession(session?: ChatBrowserSession) {
    if (preview) return;
    browserSession.current = session;
    writeChatBrowserSession(session);
    setExpiresAt(session?.expiresAt ?? 0);
  }

  function markWelcomeSeen(panelOpen: boolean) {
    if (panelOpen) setWelcomeSeen(true);
    const saved = browserSession.current;
    if (!preview && !saved?.welcomeSeen) {
      rememberBrowserSession({ ticket: saved?.ticket ?? "", welcomeSeen: true, expiresAt: saved?.expiresAt ?? Date.now() + chatBrowserSessionLifetime });
    }
  }

  async function openTicket(saved: string, greet = true): Promise<"opened" | "disabled" | "failed"> {
    if (openInFlight.current) return openInFlight.current;
    openInFlight.current = (async () => {
      try {
        // Server soft-resumes: missing/stale ticket returns a fresh session (not 401).
        // Only clear storage and retry when the HTTP layer reports unauthorized.
        let response = await post("/_/public/chat/ticket", { locale, path: previewPath ?? location.pathname, ...(saved ? { ticket: saved } : {}), ...(greet ? {} : { greet: false }) });
        if (response.unauthorized && saved) {
          rememberBrowserSession();
          response = await post("/_/public/chat/ticket", { locale, path: previewPath ?? location.pathname });
        }
        const data = response.data;
        if (data?.enabled === false) {
          setReady(false);
          loaded.current = false;
          return "disabled";
        }
        if (!data) {
          setReady(false);
          loaded.current = false;
          return "failed";
        }
        const next = typeof data.ticket === "string" ? data.ticket : "";
        if (saved && !next) {
          rememberBrowserSession();
          setWelcomeSeen(false);
        }
        setTicket(next);
        setOptions(Array.isArray(data.options) ? data.options as ChatOption[] : []);
        setMessages(Array.isArray(data.messages) ? (data.messages as Transcript[]).map(partFrom) : []);
        setReady(true);
        setError("");
        loaded.current = true;
        return "opened";
      } catch {
        setReady(false);
        loaded.current = false;
        return "failed";
      }
    })().finally(() => {
      openInFlight.current = null;
    });
    return openInFlight.current;
  }

  async function ensureTicket(allowNewConversation = true) {
    const expired = browserSessionExpired();
    const active = preview ? ticket : browserSession.current?.ticket;
    if (active && !expired) return active;
    if (!preview && !allowNewConversation && (expired || ticket || openInFlight.current)) {
      if (expired) await resetExpiredBrowserSession();
      return null;
    }
    if (starting.current) return starting.current;
    starting.current = (async () => {
      const welcome = expired ? resetExpiredBrowserSession() : openInFlight.current;
      if (welcome && await welcome !== "opened") return "";
      const greet = !omitGreeting.current;
      const response = await post("/_/public/chat/ticket", {
        locale,
        path: previewPath ?? location.pathname,
        store: true,
        ...(greet ? {} : { greet: false }),
      });
      const data = response.data;
      const next = data && typeof data.ticket === "string" ? data.ticket : "";
      if (!data || !next) return "";
      rememberBrowserSession({ ticket: next, welcomeSeen: true, expiresAt: Date.now() + chatBrowserSessionLifetime });
      omitGreeting.current = false;
      setTicket(next);
      if (Array.isArray(data.messages) && data.messages.length) {
        const stored = (data.messages as Transcript[]).map(partFrom);
        committed.current = stored;
        setMessages((current) => current.some((item) => item.role === "user" || item.kind === "thought") ? current : stored);
      }
      return next;
    })().finally(() => {
      starting.current = null;
    });
    return starting.current;
  }

  async function chooseOption(option: ChatOption) {
    if (pending) return;
    setPending(true);
    try {
      const active = await ensureTicket();
      if (!active) {
        setError(errorLabel);
        return;
      }
      const response = await post("/_/public/chat/option", { ticket: active, optionId: option.id });
      if (response.unauthorized) {
        await recoverTicket();
        return;
      }
      if (!response.data) {
        setError(errorLabel);
        return;
      }
      const added = Array.isArray(response.data.messages) ? (response.data.messages as Transcript[]).map(partFrom) : [];
      setMessages((current) => [...current, ...added]);
    } finally {
      setPending(false);
    }
  }

  async function send() {
    const content = draft.trim();
    if (!content || pending) return;
    setPending(true);
    setError("");
    turnFailed.current = false;
    appending.current = false;
    let submitted = false;
    let accepted = false;
    try {
      const active = await ensureTicket();
      if (!active) {
        setError(errorLabel);
        return;
      }
      setDraft("");
      submitted = true;
      setMessages((current) => [
        ...current,
        { role: "user", kind: "text", text: content, at: new Date().toISOString() },
        { role: "assistant", kind: "thought", phase: "waiting", steps: [] },
      ]);
      const response = await fetch("/_/public/chat/message", {
        method: "POST",
        headers: requestHeaders,
        body: JSON.stringify({ ticket: active, content, locale, path: previewPath ?? location.pathname }),
      });
      if (!response.ok || !response.body) {
        // beginChatMessage runs before the stream; 401/4xx here means the user row was not stored.
        rollbackSend(content);
        if (response.status === 401) {
          setError("");
          await recoverTicket();
        } else {
          setError(errorLabel);
        }
        return;
      }
      accepted = true;
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let finished = false;
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        buffer += decoder.decode(chunk.value, { stream: true });
        const frames = buffer.split("\n\n");
        buffer = frames.pop() ?? "";
        for (const frame of frames) finished = applyFrame(frame) || finished;
      }
      buffer += decoder.decode();
      if (buffer.trim()) finished = applyFrame(buffer) || finished;
      if (!finished) {
        turnFailed.current = true;
        setError(errorLabel);
      }
    } catch {
      if (submitted && !accepted) rollbackSend(content);
      turnFailed.current = true;
      setError(errorLabel);
    } finally {
      appending.current = false;
      const failed = turnFailed.current;
      if (accepted) setMessages((current) => finishActivity(current, failed));
      setPending(false);
    }
  }

  function applyFrame(frame: string) {
    const name = frame.match(/^event: (\w+)/m)?.[1] ?? "";
    const dataLine = frame.split("\n").find((line) => line.startsWith("data:"));
    let data: { id?: string; turnId?: string; text?: string; card?: ChatCard; name?: string; phase?: "start" | "end"; failed?: boolean; message?: string } = {};
    if (dataLine) {
      try {
        data = JSON.parse(dataLine.slice(5)) as typeof data;
      } catch {
        return false;
      }
    }
    if (name === "text" && data.text) {
      const text = data.text;
      const continueText = appending.current;
      appending.current = true;
      const at = new Date().toISOString();
      setMessages((current) => {
        if (continueText) {
          const next = [...current];
          const last = next.at(-1);
          if (last?.kind === "text" && last.role === "assistant") {
            next[next.length - 1] = { ...last, text: last.text + text, turnId: data.turnId || last.turnId };
            return next;
          }
        }
        return [...markWriting(current), { role: "assistant", kind: "text", text, at, turnId: data.turnId ?? "" }];
      });
      return false;
    }
    if (name === "card" && data.card) {
      appending.current = false;
      const card = data.card;
      const recordId = data.id ?? "";
      setMessages((current) => [...markWriting(current), { role: "assistant", kind: "card", card, recordId, turnId: data.turnId ?? "" }]);
      return false;
    }
    if (name === "status" && data.name) {
      const tool = data.name;
      const phase = data.phase === "end" ? "end" : "start";
      setMessages((current) => applyStatus(current, tool, phase, data.failed === true));
      return false;
    }
    if (name === "error") {
      turnFailed.current = true;
      setError(data.message ?? errorLabel);
      setMessages((current) => finishActivity(current, true));
    }
    if (name === "done") setMessages((current) => finishActivity(current, false));
    if (name === "done" || name === "error") appending.current = false;
    return name === "done" || name === "error";
  }

  function sameRecord(item: ChatMessage, index: number, current: ChatMessage[], recordId: string, libraryId: string) {
    if (item.kind !== "card") return false;
    if (recordId) return item.recordId === recordId;
    return item.card.id === libraryId && index === current.length - 1;
  }

  function closeShownCard(recordId: string, libraryId: string) {
    setMessages((current) => current.map((item, index) => {
      if (!sameRecord(item, index, current, recordId, libraryId)) return item;
      if (item.kind !== "card" || (item.card.type !== "choice" && item.card.type !== "form")) return item;
      return { ...item, card: { ...item.card, closed: true } };
    }));
  }

  async function submitCard(card: ChatCard, values: Record<string, string>, recordId = "") {
    if (pending) return;
    const path = previewPath ?? location.pathname;
    setPending(true);
    try {
      const active = await ensureTicket(false);
      if (active === null) return;
      if (!active) {
        setError(errorLabel);
        return;
      }
      const record = recordId || recordFrom(committed.current, card.id);
      const eventId = preview ? undefined : cmsEventId();
      const response = await post("/_/public/chat/submission", { ticket: active, id: card.id, ...(record ? { recordId: record } : {}), values, locale, ...(path.length <= 500 ? { path } : {}) });
      if (response.unauthorized) {
        await recoverTicket();
        return;
      }
      if (!response.data) {
        if (response.closed) closeShownCard(record, card.id);
        else setError(errorLabel);
        return;
      }
      if (eventId) emitCmsEvent("chat_lead", { formId: card.id }, eventId);
      setMessages((current) => current.map((item, index) => {
        if (!sameRecord(item, index, current, record, card.id) || item.kind !== "card" || item.card.type !== "form") return item;
        const labels = item.card.fields.map((field) => field.label);
        if (labels.length !== Object.keys(values).length || labels.some((label) => !Object.hasOwn(values, label))) return item;
        return {
          ...item,
          card: {
            ...item.card,
            submitted: true,
            answers: labels.map((label) => ({ label, value: values[label] ?? "" })),
          },
        };
      }));
      const message = response.data.message;
      const text = typeof message === "object" && message && "text" in message ? String((message as { text: unknown }).text) : "";
      const at = typeof message === "object" && message && "createdAt" in message ? String((message as { createdAt: unknown }).createdAt) : "";
      const turnId = typeof message === "object" && message && "turnId" in message ? String((message as { turnId: unknown }).turnId) : "";
      if (text) setMessages((current) => [...current, { role: "assistant", kind: "text", text, at: at || new Date().toISOString(), ...(turnId ? { turnId } : {}) }]);
    } finally {
      setPending(false);
    }
  }

  async function chooseCard(card: ChatCard, value: string | readonly string[], recordId = "") {
    if (pending) return;
    const path = previewPath ?? location.pathname;
    setPending(true);
    try {
      const active = await ensureTicket(false);
      if (active === null) return;
      if (!active) {
        setError(errorLabel);
        return;
      }
      const record = recordId || recordFrom(committed.current, card.id);
      const picked = Array.isArray(value) ? { values: value } : { value };
      const response = await post("/_/public/chat/choice", { ticket: active, id: card.id, ...(record ? { recordId: record } : {}), ...picked, locale, ...(path.length <= 500 ? { path } : {}) });
      if (response.unauthorized) {
        await recoverTicket();
        return;
      }
      if (!response.data) {
        if (response.closed) closeShownCard(record, card.id);
        else setError(errorLabel);
        return;
      }
      setMessages((current) => current.map((item, index) => {
        if (!sameRecord(item, index, current, record, card.id) || item.kind !== "card" || item.card.type !== "choice") return item;
        const labels = Array.isArray(value) ? value : [value];
        const options = item.card.options;
        if (labels.some((label) => !options.some((option) => option.label === label))) return item;
        if (Array.isArray(value) && !value.length) {
          const { selected: _selected, ...rest } = item.card;
          return { ...item, card: rest };
        }
        return { ...item, card: { ...item.card, selected: Array.isArray(value) ? [...value] : value } };
      }));
    } finally {
      setPending(false);
    }
  }

  function rollbackSend(content: string) {
    setDraft(content);
    setMessages((current) => {
      const user = current.at(-2);
      if (current.at(-1)?.kind === "thought" && user?.role === "user" && user.kind === "text" && user.text === content) {
        return current.slice(0, -2);
      }
      return current;
    });
  }

  async function recoverTicket() {
    rememberBrowserSession();
    if (!preview) setWelcomeSeen(false);
    setTicket("");
    setOptions([]);
    setMessages([]);
    const outcome = await openTicket("");
    if (outcome === "failed") setError(errorLabel);
    else if (outcome === "opened") setError("");
  }

  function startConversation() {
    if (pending || connecting) return;
    if (!ticket && messages.length === 0) return;
    setDraft("");
    setError("");
    setConnecting(true);
    setReady(false);
    const saved = browserSession.current;
    if (saved) rememberBrowserSession({ ...saved, ticket: "" });
    omitGreeting.current = true;
    skipGreeting.current = true;
    setOptions([]);
    setMessages([]);
    if (ticket) {
      setTicket("");
      return;
    }
    skipGreeting.current = false;
    void openTicket("", false).then((outcome) => {
      setConnecting(false);
      if (outcome === "failed") setError(errorLabel);
    });
  }

  const last = messages.at(-1);
  const showThinking = pending && last?.kind === "thought" && last.phase === "waiting" && last.steps.length === 0;

  return {
    open,
    setOpen,
    welcomeSeen,
    markWelcomeSeen,
    ticket,
    options,
    messages,
    draft,
    setDraft,
    pending,
    connecting,
    ready,
    error,
    showThinking,
    send,
    chooseOption,
    startConversation,
    submitCard,
    chooseCard,
  };
}

async function postChat(path: string, body: unknown, headers: Record<string, string>) {
  let response: Response;
  try {
    response = await fetch(path, {
      method: "POST",
      headers: { ...headers, accept: "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
    return { unauthorized: false as const, closed: false, data: undefined };
  }
  if (response.status === 401) return { unauthorized: true as const, closed: false, data: undefined };
  let payload: { data?: Record<string, unknown>; error?: { code?: string } };
  try {
    payload = await response.json() as typeof payload;
  } catch {
    return { unauthorized: false as const, closed: false, data: undefined };
  }
  if (!response.ok || payload.error || !payload.data) {
    return { unauthorized: false as const, closed: response.status === 409 && payload.error?.code !== "chat_busy", data: undefined };
  }
  return { unauthorized: false as const, closed: false, data: payload.data };
}

function updateActivity(current: ChatMessage[], update: (activity: ReplyActivity) => ReplyActivity | null): ChatMessage[] {
  for (let index = current.length - 1; index >= 0; index -= 1) {
    const message = current[index];
    if (message?.role === "user") break;
    if (message?.kind !== "thought") continue;
    if (message.phase === "complete" || message.phase === "failed") return current;
    const updated = update(message);
    if (updated === message) return current;
    return updated ? current.with(index, updated) : current.toSpliced(index, 1);
  }
  return current;
}

function markWriting(current: ChatMessage[]): ChatMessage[] {
  return updateActivity(current, (activity) => activity.phase === "writing" ? activity : { ...activity, phase: "writing" });
}

function applyStatus(current: ChatMessage[], name: string, phase: "start" | "end", failed: boolean): ChatMessage[] {
  return updateActivity(current, (activity) => {
    if (phase === "start") return { ...activity, steps: [...activity.steps, { name, running: true }] };
    const index = activity.steps.findLastIndex((step) => step.name === name && step.running);
    if (index === -1) return activity;
    const finished = { name, running: false, ...(failed ? { failed: true } : {}) };
    return { ...activity, steps: activity.steps.with(index, finished) };
  });
}

function finishActivity(current: ChatMessage[], failed: boolean): ChatMessage[] {
  return updateActivity(current, (activity) => activity.steps.length ? {
    ...activity,
    phase: failed ? "failed" : "complete",
    steps: activity.steps.map((step) => step.running ? { ...step, running: false, failed: true } : step),
  } : null);
}

/** Same role and the same clock minute: only the last text bubble in that run shows the time. */
export function showMessageTime(messages: readonly ChatMessage[], index: number) {
  const message = messages[index];
  if (!message || message.kind !== "text") return false;
  for (let next = index + 1; next < messages.length; next += 1) {
    const following = messages[next];
    if (!following || following.kind !== "text") continue;
    if (following.role !== message.role) return true;
    return !sameMinute(message.at, following.at);
  }
  return true;
}

export function formatMessageTime(value: string, locale: string) {
  const date = new Date(value);
  if (!value || Number.isNaN(date.getTime())) return "";
  const now = new Date();
  const sameDay = date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth() && date.getDate() === now.getDate();
  const time = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(date);
  if (sameDay) return time;
  const day = new Intl.DateTimeFormat(locale, { month: "numeric", day: "numeric" }).format(date);
  return `${day} ${time}`;
}

function sameMinute(left: string, right: string) {
  const start = new Date(left);
  const end = new Date(right);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return false;
  return start.getFullYear() === end.getFullYear()
    && start.getMonth() === end.getMonth()
    && start.getDate() === end.getDate()
    && start.getHours() === end.getHours()
    && start.getMinutes() === end.getMinutes();
}

function recordFrom(messages: ChatMessage[] | null, libraryId: string) {
  if (!messages) return "";
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const item = messages[index];
    if (item?.kind === "card" && item.card.id === libraryId && item.recordId) return item.recordId;
  }
  return "";
}

function partFrom(message: Transcript): ChatMessage {
  if (message.kind === "card" && message.card) {
    return { role: "assistant", kind: "card", card: message.card, recordId: message.id ?? "", turnId: message.turnId ?? "" };
  }
  return {
    role: message.role === "user" ? "user" : "assistant",
    kind: "text",
    text: message.text,
    at: message.createdAt || new Date().toISOString(),
    turnId: message.turnId ?? "",
  };
}
