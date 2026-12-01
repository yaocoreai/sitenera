import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { MessageCircle, Plus, X } from "lucide-react";
import { formatMessageTime, showMessageTime, useChatSession, type ChatCard, type ChatMessage, type ChatWindowProps } from "./contract.ts";
import { dockButton, dockEdge, floatingViewport, placeBubble, placeLauncher, placePanel, type PanelSide } from "./placement.ts";
import { ChatMessageCard, type ChatCardChrome } from "./message-card.tsx";
import launcherStyles from "./window.css?inline";
import {
  Bubble,
  ChatReplyText,
  Conversation,
  ConversationEmpty,
  Message,
  PromptInput,
  PromptInputSubmit,
  PromptInputTextarea,
  Replying,
  Suggestion,
  Suggestions,
  Thinking,
} from "./elements.tsx";

const dockStorageKey = "sitenera.chat.dock";
const previewBubbleHeight = 54;
const previewBubbleGap = 8;
const ui = {
  emptyTitle: "What can I help with?",
  emptyBody: "Ask a question, or pick a suggestion.",
  emptyAsk: "Ask a question to get started.",
  connecting: "Connecting…",
  scroll: "Scroll to latest",
  newChat: "New chat",
  unread: (count: number) => count === 1 ? "1 unread message" : `${count} unread messages`,
};
type Dock = { side: PanelSide; bottom: number };

export default function ChatWindow({
  locale,
  title,
  description,
  openLabel,
  closeLabel,
  sendLabel,
  placeholder,
  pendingLabel,
  errorLabel,
  launcherIcon = "",
  closeIcon = "",
  avatar = "",
  preview: isPreview = false,
  previewTicket,
  previewPath,
  previewLimit = 2,
  previewMaxWidth,
  panelSide = "auto",
  obstacleSelector,
}: ChatWindowProps) {
  const {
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
    send,
    chooseOption,
    startConversation,
    submitCard,
    chooseCard,
  } = useChatSession({ locale, errorLabel, preview: isPreview, previewTicket, previewPath });
  const [dock, setDock] = useState<Dock>({ side: "right", bottom: dockEdge });
  const [drag, setDrag] = useState<{ left: number; bottom: number; side: "left" | "right" } | null>(null);
  const [geometry, setGeometry] = useState<{
    viewport: ReturnType<typeof floatingViewport>;
    obstacles: { rect: DOMRect; dragging: boolean }[];
    layoutHeight: number;
    compact: boolean;
    launcherSize: number;
  }>();
  const launcher = useRef<HTMLButtonElement>(null);
  const panelClose = useRef<HTMLButtonElement>(null);
  const currentSide = useRef<PanelSide | undefined>(undefined);
  const focusPanel = useRef(false);
  const dragOrigin = useRef<{ id: number; x: number; y: number; left: number; bottom: number } | null>(null);
  const dragged = useRef(false);
  const replies = messages.filter((message) => message.role === "assistant" && message.kind !== "thought");
  const activityIndex = pending ? messages.findLastIndex((message) => message.kind === "thought") : -1;
  const activity = messages[activityIndex];
  const writingIndex = activity?.kind === "thought" && activity.phase === "writing"
    ? messages.findLastIndex((message, index) => index > activityIndex && message.kind === "text" && message.role === "assistant")
    : -1;
  const arrived = replies.length;
  const seen = useRef(0);
  const ticketSeen = useRef("");
  const [unread, setUnread] = useState(0);
  useEffect(() => {
    if (open || (!ticket && welcomeSeen)) {
      seen.current = arrived;
      ticketSeen.current = ticket;
      setUnread(0);
      return;
    }
    // A stored conversation resumed while closed was already read. Preview greetings stay unread.
    if (ticket && ticket !== ticketSeen.current) {
      ticketSeen.current = ticket;
      seen.current = arrived;
      setUnread(0);
      return;
    }
    // A shorter list is a replaced transcript, so the old baseline no longer lines up.
    if (arrived < seen.current) seen.current = 0;
    setUnread(arrived - seen.current);
  }, [open, arrived, ticket, welcomeSeen]);

  useEffect(() => {
    if (!open) return;
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setOpen(false);
        requestAnimationFrame(() => launcher.current?.focus({ preventScroll: true }));
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  useLayoutEffect(() => {
    try {
      const raw = sessionStorage.getItem(dockStorageKey);
      if (raw) {
        const parsed = JSON.parse(raw) as { side?: unknown; bottom?: unknown };
        if ((parsed.side === "left" || parsed.side === "right") && typeof parsed.bottom === "number" && Number.isFinite(parsed.bottom)) {
          setDock({ side: parsed.side, bottom: parsed.bottom });
        }
      }
    } catch {
      // Ignore a broken dock preference.
    }
  }, []);

  useLayoutEffect(() => {
    let frame = 0;
    let obstacles: Element[] = [];
    const button = launcher.current;
    const measure = () => {
      const next = obstacleSelector ? Array.from(document.querySelectorAll(obstacleSelector)) : [];
      if (obstacles.length !== next.length || next.some((element, index) => element !== obstacles[index])) {
        for (const element of obstacles) sizes.unobserve(element);
        obstacles = next;
        for (const element of obstacles) sizes.observe(element);
      }
      const launcherSize = button?.offsetWidth || dockButton;
      setGeometry({
        viewport: floatingViewport(),
        obstacles: obstacles.map((element) => ({ rect: element.getBoundingClientRect(), dragging: element.hasAttribute("data-dragging") }))
          .filter(({ rect }) => rect.width && rect.height),
        layoutHeight: window.innerHeight,
        compact: button ? getComputedStyle(button).getPropertyValue("--chat-compact").trim() === "1" : false,
        launcherSize,
      });
    };
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    };
    const sizes = new ResizeObserver(schedule);
    if (button) sizes.observe(button);
    const mutations = new MutationObserver((records) => {
      if (records.some((record) => obstacles.includes(record.target as Element)
        || (record.type === "childList" && Array.from([...record.addedNodes, ...record.removedNodes]).some((node) =>
          node instanceof Element && obstacleSelector && (node.matches(obstacleSelector) || node.querySelector(obstacleSelector)))))) schedule();
    });
    if (obstacleSelector) {
      mutations.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["style", "data-side", "data-dragging"] });
    }
    measure();
    const viewport = window.visualViewport;
    window.addEventListener("resize", schedule);
    viewport?.addEventListener("resize", schedule);
    viewport?.addEventListener("scroll", schedule);
    return () => {
      cancelAnimationFrame(frame);
      sizes.disconnect();
      mutations.disconnect();
      window.removeEventListener("resize", schedule);
      viewport?.removeEventListener("resize", schedule);
      viewport?.removeEventListener("scroll", schedule);
    };
  }, [obstacleSelector]);

  function onLauncherPointerDown(event: ReactPointerEvent<HTMLButtonElement>) {
    if (event.button !== 0) return;
    const rect = event.currentTarget.getBoundingClientRect();
    dragged.current = false;
    dragOrigin.current = { id: event.pointerId, x: event.clientX, y: event.clientY, left: rect.left, bottom: window.innerHeight - rect.bottom };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function onLauncherPointerMove(event: ReactPointerEvent<HTMLButtonElement>) {
    const origin = dragOrigin.current;
    if (!origin || origin.id !== event.pointerId) return;
    const dx = event.clientX - origin.x;
    const dy = event.clientY - origin.y;
    if (!dragged.current && Math.hypot(dx, dy) < 6) return;
    dragged.current = true;
    setDrag({
      left: origin.left + dx,
      bottom: origin.bottom - dy,
      side: event.clientX < window.innerWidth / 2 ? "left" : "right",
    });
  }

  function finishLauncherDrag(event: ReactPointerEvent<HTMLButtonElement>) {
    const origin = dragOrigin.current;
    if (!origin || origin.id !== event.pointerId) return;
    dragOrigin.current = null;
    if (!dragged.current || event.type !== "pointerup") {
      setDrag(null);
      return;
    }
    const next: Dock = {
      side: event.clientX < window.innerWidth / 2 ? "left" : "right",
      bottom: origin.bottom - (event.clientY - origin.y),
    };
    setDock(next);
    setDrag(null);
    try {
      sessionStorage.setItem(dockStorageKey, JSON.stringify(next));
    } catch {
      // The dock still moves for this page view.
    }
  }

  function onLauncherClick(event: ReactMouseEvent<HTMLButtonElement>) {
    if (dragged.current && event.detail !== 0) {
      dragged.current = false;
      return;
    }
    setOpen((value) => !value);
  }

  const viewport = geometry?.viewport;
  const size = geometry?.launcherSize ?? dockButton;
  const obstacles = geometry?.obstacles ?? [];
  const side = drag?.side ?? dock.side;
  const position = viewport && geometry ? placeLauncher(
    drag?.left ?? (dock.side === "left" ? viewport.left : viewport.right - size),
    geometry.layoutHeight - (drag?.bottom ?? dock.bottom) - size,
    viewport,
    obstacles.filter(({ dragging }) => !dragging).map(({ rect }) => rect),
    size,
  ) : undefined;
  const anchor = position && { ...position, right: position.left + size, bottom: position.top + size };
  const obstacleBounds = obstacles.map(({ rect }) => rect);
  const placement = open && anchor && viewport
    ? placePanel(anchor, viewport, obstacleBounds, panelSide, currentSide.current, geometry?.compact)
    : undefined;
  const sheet = placement?.mode === "sheet";
  const shortPanel = placement !== undefined && placement.height < 288;
  const welcoming = !ticket && !welcomeSeen;
  const limit = Number.isFinite(previewLimit) ? Math.min(5, Math.max(1, Math.trunc(previewLimit))) : 2;
  const preview = open ? [] : !ticket
    ? (welcoming ? replies.slice(0, limit) : [])
    : (unread > 0 ? replies.slice(-Math.min(unread, limit)) : []);
  const stackHeight = preview.length * (previewBubbleHeight + previewBubbleGap) - previewBubbleGap;
  const availableHeight = viewport ? viewport.bottom - viewport.top : 0;
  const bubble = preview.length && anchor && viewport && availableHeight >= previewBubbleHeight
    ? placeBubble(anchor, viewport, obstacleBounds, Math.min(stackHeight, availableHeight), previewMaxWidth)
    : undefined;
  const bubbleVisible = Boolean(bubble);
  const launcherOnRight = viewport && anchor
    ? anchor.left + anchor.right >= viewport.left + viewport.right
    : side === "right";
  const bubbleCorner = bubble?.side === "left" || (bubble?.side !== "right" && launcherOnRight)
    ? "rounded-br-none"
    : "rounded-bl-none";
  const bubbleAlignment = bubble?.side === "left" ? "items-end" : bubble?.side === "right" ? "items-start" : "items-center";

  useEffect(() => {
    if (welcoming && arrived > 0 && (bubbleVisible || open)) markWelcomeSeen(open);
  }, [welcoming, arrived, bubbleVisible, open]);

  useLayoutEffect(() => {
    currentSide.current = placement?.mode === "left" || placement?.mode === "right" ? placement.mode : undefined;
  }, [placement?.mode]);

  useLayoutEffect(() => {
    if (placement && (focusPanel.current || (sheet && (document.activeElement === launcher.current || document.activeElement === document.body)))) {
      focusPanel.current = false;
      panelClose.current?.focus({ preventScroll: true });
    }
  }, [placement?.mode]);

  function closePanel() {
    setOpen(false);
    requestAnimationFrame(() => launcher.current?.focus({ preventScroll: true }));
  }

  const panelExtras = (
    <>
      {error ? <p className="px-4 pb-2 text-xs text-danger" role="alert">{error}</p> : null}
      {options.length > 0 ? (
        <Suggestions>
          {options.map((option) => (
            <Suggestion key={option.id} disabled={pending || connecting || !ready} onClick={() => void chooseOption(option)}>{option.title}</Suggestion>
          ))}
        </Suggestions>
      ) : null}
    </>
  );

  return (
    <div
      className="fixed z-40 font-sans [&_a:focus-visible]:outline-ink! [&_button:focus-visible]:outline-ink! [&_input:focus-visible]:outline-ink! [&_select:focus-visible]:outline-ink!"
      data-chat-launcher
      data-chat-sheet={sheet || undefined}
      data-chat-preview={bubble?.side}
      style={{
        left: position?.left,
        right: position ? undefined : dockEdge,
        top: position?.top,
        bottom: position ? undefined : dockEdge,
      }}
    >
      <style>{launcherStyles}</style>
      {open && placement && position ? (
        <section
          aria-label={title}
          data-chat-panel={placement.mode}
          data-cms-preview-interactive={isPreview || undefined}
          className={`absolute flex flex-col overflow-x-hidden ${shortPanel ? "overflow-y-auto" : "overflow-y-hidden"} rounded-2xl border border-hairline bg-background text-sm text-foreground shadow-[0_20px_60px_-12px_rgba(0,0,0,0.28)]`}
          style={{ left: placement.left - position.left, top: placement.top - position.top, width: placement.width, height: placement.height }}
        >
          <header className="flex shrink-0 items-center gap-3 bg-accent px-4 py-3 text-white">
            <div className="grid size-9 shrink-0 place-items-center overflow-hidden rounded-full bg-white text-accent">
              <ChatImage src={avatar} className="size-full object-cover" fallback={<MessageCircle className="size-4" aria-hidden="true" />} />
            </div>
            <div className="min-w-0 flex-1">
              <div className="truncate font-medium">{title}</div>
              {description ? <p className="mt-0.5 line-clamp-2 wrap-anywhere text-[11px] leading-4 text-white/90">{description}</p> : null}
            </div>
            <button
              type="button"
              aria-label={ui.newChat}
              disabled={pending || connecting || !ready || (!ticket && messages.length === 0)}
              onClick={startConversation}
              className="grid size-8 shrink-0 place-items-center rounded-lg text-white hover:bg-white/15 disabled:pointer-events-none disabled:text-white/40"
            >
              <Plus className="size-6" strokeWidth={2} aria-hidden="true" />
            </button>
            <button ref={panelClose} type="button" aria-label={closeLabel} onClick={closePanel} className="grid size-8 shrink-0 place-items-center rounded-lg text-white hover:bg-white/15">
              <X className="size-5" aria-hidden="true" />
            </button>
          </header>
          <Conversation scrollLabel={ui.scroll} fade={!shortPanel && options.length > 0}>
            {messages.length === 0 && !connecting ? <ConversationEmpty title={ui.emptyTitle} description={options.length > 0 ? ui.emptyBody : ui.emptyAsk} /> : null}
            {messages.map((message, index) => {
              const key = `${ticket}:${index}:${message.kind}`;
              if (message.kind === "thought") {
                return message.phase === "waiting" ? <Message key={key} from="assistant"><Replying label={pendingLabel} /></Message> : null;
              }
              return (
                <Message key={key} from={message.role}>
                  {message.kind === "text" ? (
                    <Bubble
                      time={showMessageTime(messages, index) ? formatMessageTime(message.at, locale) : ""}
                      align={message.role === "user" ? "end" : "start"}
                      pendingLabel={index === writingIndex ? pendingLabel : undefined}
                    >
                      {message.role === "assistant" ? <ChatReplyText text={message.text} /> : message.text}
                    </Bubble>
                  ) : (
                    <CardView
                      card={message.card}
                      recordId={message.recordId ?? ""}
                      busy={pending}
                      interactive={cardOpen(messages, index)}
                      onSubmit={submitCard}
                      onChoose={chooseCard}
                    />
                  )}
                </Message>
              );
            })}
            {connecting && !ticket ? (
              <div className="flex flex-1 items-center justify-center">
                <Thinking label={ui.connecting} />
              </div>
            ) : null}
            {shortPanel && panelExtras}
          </Conversation>
          {!shortPanel && panelExtras}
          <PromptInput compact={shortPanel} onSubmit={() => void send()} disabled={pending || connecting || !ready}>
            <PromptInputTextarea value={draft} placeholder={placeholder} onChange={(event) => setDraft(event.target.value)} />
            <PromptInputSubmit label={sendLabel} enabled={Boolean(draft.trim())} />
          </PromptInput>
        </section>
      ) : null}
      <button
        type="button"
        ref={launcher}
        aria-expanded={open}
        style={sheet ? { visibility: "hidden" } : undefined}
        aria-label={open ? closeLabel : unread > 0 ? `${openLabel}, ${ui.unread(unread)}` : openLabel}
        onClick={onLauncherClick}
        onPointerDown={onLauncherPointerDown}
        onPointerMove={onLauncherPointerMove}
        onPointerUp={finishLauncherDrag}
        onPointerCancel={finishLauncherDrag}
        className={`relative grid size-full place-items-center overflow-hidden rounded-full bg-accent text-white shadow-lg shadow-accent/30 touch-none select-none hover:bg-accent/90 ${drag ? "cursor-grabbing" : "cursor-grab"}`}
      >
        {open ? (
          <ChatImage src={closeIcon} className="size-[var(--chat-launcher-icon-size,1.5rem)] object-contain" fallback={<X className="size-[var(--chat-launcher-icon-size,1.5rem)]" aria-hidden="true" />} />
        ) : (
          <ChatImage src={launcherIcon} className="size-[var(--chat-launcher-icon-size,1.5rem)] object-contain" fallback={<MessageCircle className="size-[var(--chat-launcher-icon-size,1.5rem)]" aria-hidden="true" />} />
        )}
      </button>
      {bubble && position ? (
        <div
          className={`pointer-events-none absolute flex flex-col ${bubbleAlignment} ${bubble.height < stackHeight ? "overflow-y-auto overscroll-contain" : ""}`}
          style={{ left: bubble.left - position.left, top: bubble.top - position.top, width: bubble.width, height: bubble.height, gap: previewBubbleGap }}
        >
          {preview.map((message, index) => (
            <div key={index} data-chat-preview-bubble className={`pointer-events-auto w-fit max-w-full shrink-0 rounded-xl border text-foreground shadow-md ${bubbleCorner}`} style={{ height: previewBubbleHeight }}>
              <button
                type="button"
                className="flex size-full min-w-0 cursor-pointer items-center gap-2 rounded-[inherit] px-3 text-start"
                onClick={() => {
                  focusPanel.current = true;
                  setOpen(true);
                }}
              >
                <span className="grid size-8 shrink-0 place-items-center overflow-hidden rounded-full bg-(--chat-preview-ink) text-white">
                  <ChatImage src={avatar} className="size-full object-cover" fallback={<MessageCircle className="size-4" aria-hidden="true" />} />
                </span>
                <span className="grid min-w-0 flex-1 grid-cols-1 gap-0.5">
                  <span className="truncate text-xs leading-4 font-medium text-(--chat-preview-ink)">{title}</span>
                  <span className="truncate text-sm leading-[1.125rem]">{previewText(message) || openLabel}</span>
                </span>
              </button>
            </div>
          ))}
        </div>
      ) : null}
      {open || unread < 1 ? null : (
        <span
          className={`pointer-events-none absolute top-0 z-10 grid h-5 min-w-5 -translate-y-1/4 place-items-center rounded-full bg-danger px-1 text-[11px] font-medium leading-none text-white tabular-nums ring-2 ring-background ${side === "left" ? "right-0 translate-x-1/4" : "left-0 -translate-x-1/4"}`}
          aria-hidden="true"
        >
          {unread > 99 ? "99+" : unread}
        </span>
      )}
    </div>
  );
}

function previewText(message: ChatMessage) {
  if (message.kind === "text") return message.text.trim();
  if (message.kind !== "card") return "";
  const { card } = message;
  if ("text" in card) return card.text.trim() || ("prompt" in card ? card.prompt?.trim() ?? "" : "");
  if ("description" in card && card.description.trim()) return card.description.trim();
  if ("title" in card && card.title.trim()) return card.title.trim();
  if ("label" in card && card.label.trim()) return card.label.trim();
  return card.alt.trim();
}

function ChatImage({ src, className, fallback, alt = "" }: { src: string; className: string; fallback: ReactNode; alt?: string }) {
  const [failed, setFailed] = useState(false);
  if (!src || failed) return fallback;
  return <img src={src} alt={alt} draggable={false} className={className} onError={() => setFailed(true)} />;
}

const visitorChatCardChrome: ChatCardChrome = {
  bubble: "bg-surface",
  muted: "text-muted",
  well: "bg-background text-muted",
  choiceIdle: "border-hairline bg-background hover:bg-surface",
  choiceOn: "border-accent bg-accent text-white",
  control: "border border-hairline bg-background",
  submit: "border-accent bg-accent text-white",
  url: (value) => value,
};

function cardAnswered(card: ChatCard) {
  if (card.type === "choice") {
    if (card.closed) return true;
    if (Array.isArray(card.selected)) return card.selected.length > 0;
    return typeof card.selected === "string" && card.selected.length > 0;
  }
  if (card.type === "form") return Boolean(card.submitted) || Boolean(card.closed);
  return false;
}

function cardOpen(messages: readonly ChatMessage[], index: number) {
  const message = messages[index];
  if (!message || message.kind !== "card") return false;
  const card = message.card;
  if (card.type !== "choice" && card.type !== "form") return true;
  if (cardAnswered(card)) return false;
  const turn = message.turnId ?? "";
  for (let later = index + 1; later < messages.length; later += 1) {
    const next = messages[later];
    if (!next || next.kind === "thought") continue;
    if (!turn || next.turnId !== turn) return false;
  }
  return true;
}

function CardView({
  card,
  recordId,
  busy,
  interactive,
  onSubmit,
  onChoose,
}: {
  card: ChatCard;
  recordId: string;
  busy: boolean;
  interactive: boolean;
  onSubmit: (card: ChatCard, values: Record<string, string>, recordId: string) => Promise<void>;
  onChoose: (card: ChatCard, value: string | readonly string[], recordId: string) => Promise<void>;
}) {
  return (
    <ChatMessageCard
      card={card}
      chrome={visitorChatCardChrome}
      interactive={interactive}
      busy={busy}
      onChoose={(value) => void onChoose(card, value, recordId)}
      onSubmit={(values) => void onSubmit(card, values, recordId)}
    />
  );
}
