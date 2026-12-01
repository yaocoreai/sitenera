import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
  type TextareaHTMLAttributes,
} from "react";
import {
  ArrowDown,
  ArrowUp,
  LoaderCircle,
  MessageCircleDashed,
} from "lucide-react";

import { publicHref } from "../refs.ts";

export function ChatReplyText({ text }: { text: string }) {
  const reply = text.trim();
  const parts: ReactNode[] = [];
  let offset = 0;
  for (const match of reply.matchAll(/\[([^\]\n]+)\]\( *([^()\s]+(?:\([^()\s]*\)[^()\s]*)*) *\)/g)) {
    const href = publicHref(match[2]);
    if (!href) continue;
    parts.push(reply.slice(offset, match.index));
    parts.push(<a key={match.index} href={href} target="_blank" rel="noopener noreferrer" className="underline">{match[1]}</a>);
    offset = match.index + match[0].length;
  }
  return <>{parts}{reply.slice(offset)}</>;
}

const PromptContext = createContext({ disabled: false, compact: false });

export function Conversation({
  children,
  scrollLabel,
  fade = false,
}: {
  children: ReactNode;
  scrollLabel: string;
  fade?: boolean;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const [away, setAway] = useState(false);

  useLayoutEffect(() => {
    const node = scroller.current;
    if (!node || !pinned.current) return;
    node.scrollTop = node.scrollHeight;
  }, [children]);

  function onScroll() {
    const node = scroller.current;
    if (!node) return;
    const atBottom = node.scrollHeight - node.scrollTop - node.clientHeight < 64;
    pinned.current = atBottom;
    setAway((current) => (current === !atBottom ? current : !atBottom));
  }

  function jump() {
    const node = scroller.current;
    if (!node) return;
    pinned.current = true;
    node.scrollTop = node.scrollHeight;
    setAway(false);
  }

  return (
    <div className="relative min-h-0 flex-1">
      <div
        ref={scroller}
        className="flex h-full flex-col gap-1.5 overflow-y-auto px-4 py-4 [scrollbar-width:thin]"
        onScroll={onScroll}
      >
        {children}
      </div>
      {fade ? (
        <div
          className="pointer-events-none absolute inset-x-0 bottom-0 h-6"
          style={{ backgroundImage: "linear-gradient(to bottom, rgb(from var(--color-background) r g b / 0), var(--color-background))" }}
          aria-hidden="true"
        />
      ) : null}
      {away ? (
        <button
          type="button"
          aria-label={scrollLabel}
          onClick={jump}
          className="absolute bottom-3 left-1/2 z-10 grid size-8 -translate-x-1/2 place-items-center rounded-full border border-hairline bg-background text-foreground shadow-md"
        >
          <ArrowDown className="size-4" aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
}

export function ConversationEmpty({ title, description }: { title: string; description: string }) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
      <div className="grid size-10 place-items-center rounded-xl bg-surface text-muted">
        <MessageCircleDashed className="size-5" aria-hidden="true" />
      </div>
      <p className="font-medium text-foreground">{title}</p>
      <p className="max-w-64 text-sm leading-relaxed text-muted">{description}</p>
    </div>
  );
}

export function Message({ from, children }: { from: "user" | "assistant"; children: ReactNode }) {
  const user = from === "user";
  return (
    <article className={user ? "flex w-full justify-end" : "flex w-full min-w-0"} data-role={from}>
      <div className={user ? "max-w-[80%]" : "flex w-full min-w-0 flex-col gap-2.5"}>{children}</div>
    </article>
  );
}

export function Bubble({
  children,
  time,
  align = "start",
  pendingLabel,
}: {
  children: ReactNode;
  time?: string;
  align?: "start" | "end";
  pendingLabel?: string;
}) {
  const end = align === "end";
  return (
    <div className={`flex w-fit flex-col gap-2 ${end ? "max-w-full items-end" : "max-w-[80%] items-start"}`}>
      <div className={`max-w-full bg-surface px-3 py-2 text-sm leading-relaxed wrap-break-word whitespace-pre-wrap text-foreground ${end ? "rounded-xl rounded-tr-none" : "rounded-xl rounded-bl-none"}`}>
        {children}
        {pendingLabel !== undefined ? (
          <ReplyingStatus label={pendingLabel} className="mt-1 block text-left text-xs text-muted" />
        ) : null}
      </div>
      {time ? <time className="px-0.5 text-[10px] leading-none text-muted tabular-nums">{time}</time> : null}
    </div>
  );
}

export function Thinking({ label }: { label: string }) {
  return (
    <div className="flex items-center gap-2 text-sm text-muted">
      <LoaderCircle className="size-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
      <span>{label}</span>
    </div>
  );
}

export function Replying({ label }: { label: string }) {
  return (
    <Bubble>
      <ReplyingStatus label={label} />
    </Bubble>
  );
}

function ReplyingStatus({ label, className }: { label: string; className?: string }) {
  const text = label.trimEnd().replace(/[.…]+$/u, "") || "Replying";
  return (
    <span role="status" className={className}>
      <span className="sr-only">{text}…</span>
      <span aria-hidden="true">{text}<span data-chat-reply-dots><span>.</span><span>.</span><span>.</span></span></span>
    </span>
  );
}

export function Suggestions({ children }: { children: ReactNode }) {
  const scroller = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ left: false, right: false });

  function measure() {
    const node = scroller.current;
    if (!node) return;
    const left = node.scrollLeft > 1;
    const right = node.scrollLeft + node.clientWidth < node.scrollWidth - 1;
    setEdges((current) => (current.left === left && current.right === right ? current : { left, right }));
  }

  useLayoutEffect(() => {
    const node = scroller.current;
    if (!node) return;
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    for (const child of node.children) observer.observe(child);
    return () => observer.disconnect();
  }, [children]);

  const mask = suggestionMask(edges);
  return (
    <div
      ref={scroller}
      onScroll={measure}
      className="flex shrink-0 gap-2 overflow-x-auto overscroll-x-contain px-3 pb-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      style={mask ? { maskImage: mask, WebkitMaskImage: mask } : undefined}
    >
      {children}
    </div>
  );
}

function suggestionMask(edges: { left: boolean; right: boolean }) {
  if (!edges.left && !edges.right) return "";
  const start = edges.left ? "transparent" : "#000";
  const end = edges.right ? "transparent" : "#000";
  return `linear-gradient(to right, ${start}, #000 1.75rem, #000 calc(100% - 1.75rem), ${end})`;
}

export function Suggestion({
  children,
  onClick,
  disabled = false,
}: {
  children: ReactNode;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className="shrink-0 rounded-full border border-hairline bg-background px-3 py-1 text-sm text-foreground transition-colors hover:bg-surface disabled:cursor-default disabled:opacity-50"
    >
      {children}
    </button>
  );
}

export function PromptInput({
  children,
  onSubmit,
  disabled = false,
  compact = false,
}: {
  children: ReactNode;
  onSubmit: () => void;
  disabled?: boolean;
  compact?: boolean;
}) {
  return (
    <PromptContext.Provider value={{ disabled, compact }}>
      <form
        className={compact ? "shrink-0 px-2 pb-2" : "shrink-0 px-3 pb-3"}
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          if (!disabled) onSubmit();
        }}
      >
        <div className={`flex ${compact ? "items-end" : "flex-col"} rounded-xl border border-hairline bg-background transition-colors focus-within:border-ink focus-within:ring-3 focus-within:ring-ink/10`}>
          {children}
        </div>
      </form>
    </PromptContext.Provider>
  );
}

export function PromptInputTextarea({
  disabled,
  className,
  rows,
  ...props
}: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  const prompt = useContext(PromptContext);
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const node = field.current;
    if (!node) return;
    node.style.height = "auto";
    node.style.height = `${Math.min(node.scrollHeight, 128)}px`;
  }, [props.value]);
  return (
    <textarea
      {...props}
      ref={field}
      rows={rows ?? 1}
      disabled={Boolean(prompt.disabled || disabled)}
      className={className ?? `min-w-0 w-full resize-none bg-transparent px-3 text-sm leading-relaxed text-foreground outline-none placeholder:text-muted disabled:opacity-60 ${prompt.compact ? "min-h-10 max-h-14 py-2" : "min-h-14 max-h-32 py-3"}`}
      onKeyDown={(event) => {
        props.onKeyDown?.(event);
        if (event.defaultPrevented || event.nativeEvent.isComposing) return;
        if (event.key === "Enter" && !event.shiftKey) {
          event.preventDefault();
          event.currentTarget.form?.requestSubmit();
        }
      }}
    />
  );
}

export function PromptInputSubmit({
  label,
  pending = false,
  enabled = true,
}: {
  label: string;
  pending?: boolean;
  enabled?: boolean;
}) {
  const prompt = useContext(PromptContext);
  return (
    <div className={prompt.compact ? "flex shrink-0 items-center p-1" : "flex items-center px-2.5 pb-2"}>
      <button
        type="submit"
        aria-label={label}
        disabled={prompt.disabled || !enabled}
        className={`ml-auto grid size-8 place-items-center rounded-full bg-accent text-white transition-colors hover:bg-accent/90 disabled:cursor-default ${pending ? "" : "disabled:bg-fog disabled:opacity-100"}`}
      >
        {pending ? (
          <LoaderCircle className="size-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
        ) : (
          <ArrowUp className="size-4" aria-hidden="true" />
        )}
      </button>
    </div>
  );
}
