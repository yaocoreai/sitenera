import { useState, type ReactNode } from "react";
import { Camera, Check, ChevronDown, File, Link2, MessageCircle, Phone } from "lucide-react";

export type ChatShownOption = { label: string };
export type ChatShownReach =
  | { type: "link"; url: string; target: "_self" | "_blank"; detail: string; text?: string }
  | { type: "method"; text: string };
export type ChatShownCard =
  | { id?: string; type: "text"; text: string }
  | { id?: string; type: "image"; image: string; alt: string; url?: string }
  | { id?: string; type: "file"; image: string; alt: string; source: { kind?: string; url: string }; label: string; assetType: string }
  | { id?: string; type: "link"; url: string; target: "_self" | "_blank"; assetId: string; alt: string; description: string }
  | { id?: string; type: "rich"; assetId: string; title: string; description: string; url: string; target: "_self" | "_blank"; alt: string }
  | { id?: string; type: "social"; kind: string; assetId: string; alt: string; title: string; description: string; reach: ChatShownReach }
  | { id?: string; type: "choice"; text: string; selection?: "multiple"; submit?: string; options: readonly ChatShownOption[]; selected?: string | readonly string[] }
  | { id?: string; type: "form"; text: string; submit?: string; fields: readonly { label: string; type: string; placeholder?: string; options: readonly ChatShownOption[] }[]; submitted?: boolean; answers?: readonly { label: string; value: string }[] };

export type ChatCardChrome = {
  bubble: string;
  muted: string;
  well: string;
  choiceIdle: string;
  choiceOn: string;
  control: string;
  submit: string;
  url: (value: string) => string;
};

export function ChatMessageCard({
  card,
  chrome,
  interactive = false,
  busy = false,
  onChoose,
  onSubmit,
}: {
  card: ChatShownCard;
  chrome: ChatCardChrome;
  interactive?: boolean;
  busy?: boolean;
  onChoose?: (value: string | readonly string[]) => void;
  onSubmit?: (values: Record<string, string>) => void;
}) {
  const [picked, setPicked] = useState("");
  const [pickedMany, setPickedMany] = useState<string[]>([]);
  const [values, setValues] = useState<Record<string, string>>({});
  const [sent, setSent] = useState(false);
  if (card.type === "text") {
    return <div className={`w-fit max-w-[80%] rounded-xl rounded-bl-none px-3 py-2 text-sm leading-relaxed wrap-break-word whitespace-pre-wrap text-foreground ${chrome.bubble}`}>{card.text}</div>;
  }
  if (card.type === "image") {
    const className = `flex w-max max-w-[80%] overflow-hidden rounded-xl rounded-bl-none px-3 py-2 ${chrome.bubble}`;
    const image = <CardImage src={chrome.url(card.image)} className="block h-auto max-h-64 min-w-0 max-w-full rounded-lg" alt={card.alt} fallback={null} />;
    if (!card.url) return <div className={className}>{image}</div>;
    return <a href={chrome.url(card.url)} target="_blank" rel="noreferrer" className={className}>{image}</a>;
  }
  if (card.type === "file") {
    const address = card.source.url;
    return (
      <a href={chrome.url(address)} target="_blank" rel="noreferrer" className={`flex w-max max-w-[80%] items-center gap-3 rounded-xl rounded-bl-none px-3 py-2 ${chrome.bubble}`}>
        <span className={`flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-lg ${chrome.well}`}>
          <CardImage src={chrome.url(card.image)} className="size-10 object-cover" alt={card.alt || card.label} fallback={<File className="size-5" aria-hidden="true" />} />
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="truncate text-sm font-medium text-foreground">{card.label}</span>
          <span className={`truncate text-xs ${chrome.muted}`}>
            <span className="capitalize">{card.assetType}</span>
            <span> {address}</span>
          </span>
        </span>
      </a>
    );
  }
  if (card.type === "link") {
    return (
      <a href={chrome.url(card.url)} target="_blank" rel="noreferrer" className={`flex w-max max-w-[80%] items-center gap-3 rounded-xl rounded-bl-none px-3 py-2 ${chrome.bubble}`}>
        <span className={`flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-lg ${chrome.well}`}>
          <CardImage src={chrome.url(card.assetId)} className="size-10 object-cover" alt={card.alt || card.description} fallback={<Link2 className="size-5" aria-hidden="true" />} />
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="truncate text-sm font-medium text-foreground">{card.description}</span>
          <span className={`truncate text-xs ${chrome.muted}`}>
            <span className="capitalize">link</span>
            <span> {card.url}</span>
          </span>
        </span>
      </a>
    );
  }
  if (card.type === "rich") {
    return (
      <a href={chrome.url(card.url)} target="_blank" rel="noreferrer" className={`flex w-full max-w-[80%] flex-col gap-2 overflow-hidden rounded-xl rounded-bl-none ${chrome.bubble}`}>
        <CardImage src={chrome.url(card.assetId)} className="max-h-40 w-full object-cover" alt={card.alt || card.title} fallback={null} />
        <span className="flex flex-col gap-1 px-3 pb-3">
          <span className="line-clamp-2 text-sm font-medium text-foreground">{card.title}</span>
          <span className={`line-clamp-3 text-sm leading-relaxed ${chrome.muted}`}>{card.description}</span>
        </span>
      </a>
    );
  }
  if (card.type === "social") return <SocialCard card={card} chrome={chrome} />;
  if (card.type === "choice") {
    const multiple = card.selection === "multiple";
    const stored = Array.isArray(card.selected)
      ? [...card.selected]
      : typeof card.selected === "string" && card.selected
        ? [card.selected]
        : [];
    const draft = multiple ? pickedMany : (picked ? [picked] : []);
    const locked = stored.length > 0 || (interactive && !onChoose && sent);
    const chosen = stored.length > 0 ? stored : draft;
    const active = (label: string) => chosen.includes(label);
    return (
      <form
        className={`flex w-full max-w-[80%] flex-col gap-2 rounded-xl rounded-bl-none px-3 py-2 ${chrome.bubble}`}
        onSubmit={(event) => {
          event.preventDefault();
          if (!interactive || locked || busy || !chosen.length) return;
          if (multiple) {
            if (onChoose) onChoose(chosen);
            else setSent(true);
            return;
          }
          const label = chosen[0];
          if (!label) return;
          if (onChoose) onChoose(label);
          else setSent(true);
        }}
      >
        <p className="text-sm leading-relaxed wrap-break-word whitespace-pre-wrap">{card.text}</p>
        <div className="flex w-full flex-col gap-1.5">
          {card.options.map((option) => {
            const on = active(option.label);
            return (
              <button
                key={option.label}
                type="button"
                disabled={!interactive || locked || busy}
                onClick={() => {
                  if (multiple) {
                    setPickedMany(on ? chosen.filter((label) => label !== option.label) : [...chosen, option.label]);
                    return;
                  }
                  setPicked(option.label);
                }}
                className={`relative block w-full min-w-0 rounded-lg border px-8 py-1.5 text-center text-sm wrap-break-word whitespace-normal disabled:cursor-default ${chrome.choiceIdle}`}
              >
                {option.label}
                {on ? <Check className="pointer-events-none absolute top-1/2 right-3 size-3.5 -translate-y-1/2" aria-hidden="true" /> : null}
              </button>
            );
          })}
        </div>
        <button className={`mt-1 block w-full min-w-0 rounded-lg border px-3 py-1.5 text-center text-sm wrap-break-word whitespace-normal disabled:cursor-default disabled:opacity-50 ${chrome.submit}`} type="submit" disabled={!interactive || busy || locked || !chosen.length}>
          {card.submit || "Submit"}
        </button>
      </form>
    );
  }
  const submitted = card.submitted || (interactive && !onSubmit && sent);
  const saved = (label: string) => card.answers?.find((item) => item.label === label)?.value ?? values[label] ?? "";
  const complete = card.fields.every((field) => saved(field.label).trim().length > 0);
  return (
    <form
      className={`flex w-full max-w-[80%] flex-col gap-2.5 rounded-xl rounded-bl-none px-3 py-2 ${chrome.bubble}`}
      onSubmit={(event) => {
        event.preventDefault();
        if (!interactive || !complete || submitted) return;
        if (onSubmit) onSubmit(values);
        else setSent(true);
      }}
    >
      <p className="text-sm leading-relaxed wrap-break-word whitespace-pre-wrap">{card.text}</p>
      {card.fields.map((field) => (
        <label key={field.label} className={`flex w-full min-w-0 flex-col gap-1 text-xs wrap-break-word ${chrome.muted}`}>
          {field.label}
          {submitted ? (
            <span className="text-sm whitespace-pre-wrap text-foreground">{saved(field.label)}</span>
          ) : field.type === "textarea" ? (
            <textarea className={`min-h-16 w-full rounded-lg px-2.5 py-1.5 text-sm text-foreground ${chrome.control}`} maxLength={1_200} placeholder={field.placeholder} disabled={!interactive} value={values[field.label] ?? ""} onChange={(event) => setValues({ ...values, [field.label]: event.target.value.slice(0, 1_200) })} />
          ) : field.type === "select" ? (
            <span className="relative block w-full min-w-0">
              <select className={`w-full appearance-none rounded-lg py-1.5 pr-8 pl-2.5 text-left text-sm ${chrome.control} ${values[field.label] ? "text-foreground" : chrome.muted}`} disabled={!interactive} value={values[field.label] ?? ""} onChange={(event) => setValues({ ...values, [field.label]: event.target.value })}>
                <option value="">{field.placeholder ?? ""}</option>
                {field.options.map((option) => <option key={option.label} value={option.label}>{option.label}</option>)}
              </select>
              <ChevronDown className={`pointer-events-none absolute top-1/2 right-2.5 size-3.5 -translate-y-1/2 ${chrome.muted}`} aria-hidden="true" />
            </span>
          ) : (
            <input className={`w-full rounded-lg px-2.5 py-1.5 text-sm text-foreground ${chrome.control}`} type="text" maxLength={1_200} placeholder={field.placeholder} disabled={!interactive} value={values[field.label] ?? ""} onChange={(event) => setValues({ ...values, [field.label]: event.target.value.slice(0, 1_200) })} />
          )}
        </label>
      ))}
      <button className={`mt-1 block w-full min-w-0 rounded-lg border px-3 py-1.5 text-center text-sm wrap-break-word whitespace-normal disabled:cursor-default disabled:opacity-50 ${chrome.submit}`} type="submit" disabled={!interactive || busy || submitted || !complete}>
        {card.submit || "Submit"}
      </button>
    </form>
  );
}

function SocialCard({ card, chrome }: { card: Extract<ChatShownCard, { type: "social" }>; chrome: ChatCardChrome }) {
  const href = card.reach.type === "link" ? card.reach.url : "";
  const address = card.reach.type === "link" ? card.reach.url : card.reach.text;
  const className = `flex w-max max-w-[80%] items-center gap-3 rounded-xl rounded-bl-none px-3 py-2 ${chrome.bubble}`;
  const body = (
    <>
      <span className={`flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-lg ${chrome.well}`}>
        <CardImage src={chrome.url(card.assetId)} className="size-10 object-cover" alt={card.alt || card.title} fallback={<SocialIcon kind={card.kind} />} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-sm font-medium text-foreground">{card.title}</span>
        <span className={`truncate text-xs ${chrome.muted}`}>
          <span className="capitalize">{card.kind}</span>
          {address ? <span> {address}</span> : null}
        </span>
      </span>
    </>
  );
  return href ? <a href={chrome.url(href)} target="_blank" rel="noreferrer" className={className}>{body}</a> : <div className={className}>{body}</div>;
}

function CardImage({ src, className, fallback, alt = "" }: { src: string; className: string; fallback: ReactNode; alt?: string }) {
  const [failed, setFailed] = useState(false);
  if (!src || failed) return fallback;
  return <img src={src} alt={alt} draggable={false} className={className} onError={() => setFailed(true)} />;
}

function SocialIcon({ kind }: { kind: string }) {
  const tone = kind === "facebook" ? "#1877F2" : kind === "instagram" ? "#E1306C" : kind === "whatsapp" ? "#25D366" : kind === "webchat" ? "currentColor" : "#06C755";
  const Icon = kind === "instagram" ? Camera : kind === "whatsapp" ? Phone : MessageCircle;
  return <Icon className="size-5 shrink-0" style={{ color: tone }} aria-hidden="true" />;
}
