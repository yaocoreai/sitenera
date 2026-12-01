const opener = "[[";
const markerLimit = 12_000;

export type MarkerEvent =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "card"; readonly id: string; readonly spoken?: Readonly<Record<string, unknown>> };

export type CardMarkerParser = {
  push(delta: string): MarkerEvent[];
  finish(): MarkerEvent[];
};

export function createCardMarkerParser(allowed: () => ReadonlySet<string>, files?: ReadonlyMap<string, string>, sources?: ReadonlyMap<string, { href: string; title: string }>): CardMarkerParser {
  let pending = "";
  let holding = false;
  return {
    push(delta) {
      const events: MarkerEvent[] = [];
      for (const char of delta) {
        if (!holding) {
          if (char === "[") {
            holding = true;
            pending = "[";
          } else {
            events.push({ type: "text", text: char });
          }
          continue;
        }
        pending += char;
        if (pending === "[") continue;
        if (pending === "[[") continue;
        if (!pending.startsWith(opener)) {
          events.push({ type: "text", text: pending });
          pending = "";
          holding = false;
          continue;
        }
        if (!pending.endsWith("]]")) {
          if (pending.length > markerLimit) {
            pending = "";
            holding = false;
          }
          continue;
        }
        const raw = pending.slice(opener.length, -2).trim();
        const parsed = parsedMarker(raw);
        if (parsed === undefined && (raw.startsWith("{") || raw.startsWith("["))) {
          if (pending.length > markerLimit) {
            pending = "";
            holding = false;
          }
          continue;
        }
        const link = replyLink(parsed, files, sources);
        if (link !== undefined) {
          if (link) events.push({ type: "text", text: link });
        } else {
          const id = markerId(parsed, allowed());
          const spoken = spokenMarker(parsed);
          if (id) events.push(spoken ? { type: "card", id, spoken } : { type: "card", id });
        }
        pending = "";
        holding = false;
      }
      return coalesce(events);
    },
    finish() {
      if (!holding) return [];
      const text = pending.startsWith(opener) ? "" : pending;
      pending = "";
      holding = false;
      return text ? [{ type: "text", text }] : [];
    },
  };
}

function replyLink(
  parsed: unknown,
  files?: ReadonlyMap<string, string>,
  sources?: ReadonlyMap<string, { href: string; title: string }>,
) {
  if (!parsed || typeof parsed !== "object") return undefined;
  const marker = parsed as { sourceId?: unknown; fileId?: unknown; label?: unknown };
  const source = typeof marker.sourceId === "string" ? sources?.get(marker.sourceId) : undefined;
  const href = typeof marker.sourceId === "string" ? source?.href
    : typeof marker.fileId === "string" ? files?.get(marker.fileId) : undefined;
  if (typeof marker.sourceId !== "string" && typeof marker.fileId !== "string") return undefined;
  if (!href) return "";
  const fallback = typeof marker.sourceId === "string" ? "Source" : "Download";
  const label = typeof marker.label === "string" ? marker.label : source?.title ?? fallback;
  const title = label.replace(/[\[\]\r\n]/g, " ").trim() || fallback;
  return `[${title}](${href.replace(/[() ]/g, char => "%" + char.charCodeAt(0).toString(16))})`;
}

function parsedMarker(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

function markerId(parsed: unknown, allowed: ReadonlySet<string>) {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return "";
  const id = (parsed as { id?: unknown }).id;
  return typeof id === "string" && allowed.has(id) ? id : "";
}

function spokenMarker(parsed: unknown): Readonly<Record<string, unknown>> | undefined {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
  const row = parsed as Record<string, unknown>;
  return Object.keys(row).some((key) => key !== "id") ? row : undefined;
}

function coalesce(events: MarkerEvent[]): MarkerEvent[] {
  const merged: MarkerEvent[] = [];
  for (const event of events) {
    const last = merged.at(-1);
    if (event.type === "text" && last?.type === "text") {
      merged[merged.length - 1] = { type: "text", text: last.text + event.text };
    } else if (event.type === "text" && !event.text) {
      continue;
    } else {
      merged.push(event);
    }
  }
  return merged;
}
