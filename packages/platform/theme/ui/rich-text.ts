import type { ErrorPayload, PagePayload } from "../payload.ts";
import { asRecord, assetUrl, entryHref, entryTitle, findAsset, findEntry, httpsAddress, localeHref, publicStoredReferenceKind, readString, sameSitePath, type PublicStoredReferenceKind } from "../refs.ts";
import { withPreviewTicket } from "../preview-ticket.ts";
import { assetElementHtml, fileCard, fileCardHtml } from "./asset-html.ts";

type RichTextSource = PagePayload | ErrorPayload;

const youtubeHosts = new Set(["www.youtube.com", "youtube.com", "m.youtube.com", "www.youtube-nocookie.com", "youtube-nocookie.com"]);
const youtubeShortHosts = new Set(["youtu.be"]);
const youtubeIdPattern = /^[A-Za-z0-9_-]{1,128}$/;

export function youtubePlaybackUrl(value: string) {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return "";
  }
  if (url.protocol !== "https:" || url.username || url.password) return "";
  const host = url.hostname.toLowerCase();
  if (!youtubeHosts.has(host) && !youtubeShortHosts.has(host)) return "";
  const parts = url.pathname.split("/").filter(Boolean);
  const id = youtubeShortHosts.has(host)
    ? parts[0]
    : parts[0] === "embed" || parts[0] === "shorts" || parts[0] === "v" || parts[0] === "live"
      ? parts[1]
      : parts[0] === "watch"
        ? url.searchParams.get("v") ?? undefined
        : undefined;
  return id && youtubeIdPattern.test(id) ? `https://www.youtube-nocookie.com/embed/${id}` : "";
}

const embedUrlFacts = {
  youtube: { hosts: ["www.youtube.com", "www.youtube-nocookie.com"], path: /^\/embed\/[A-Za-z0-9_-]{1,128}$/, query: "empty" as const, group: "video" as const },
  vimeo: { hosts: ["player.vimeo.com"], path: /^\/video\/\d{1,20}$/, query: "empty" as const, group: "video" as const },
  spotify: { hosts: ["open.spotify.com"], path: /^\/embed\/(?:album|episode|playlist|show|track)\/[A-Za-z0-9]{1,128}$/, query: "empty" as const, group: "audio" as const },
  soundcloud: { hosts: ["w.soundcloud.com"], path: /^\/player\/$/, query: { name: "url", pattern: /^https:\/\/api\.soundcloud\.com\/tracks\/\d{1,20}$/ }, group: "audio" as const },
};

export type CmsEmbedGroup = "video" | "audio";

export function cmsEmbedGroup(value: string): CmsEmbedGroup | undefined {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.hash) return undefined;
  const fact = Object.values(embedUrlFacts).find((item) => embedUrlMatches(item, url));
  return fact?.group;
}

export function isCmsEmbedUrl(value: string) {
  return cmsEmbedGroup(value) !== undefined;
}

const spotifyEmbedHeights = {
  track: 152,
  episode: 152,
  album: 352,
  playlist: 352,
  show: 351,
} as const;

export function cmsEmbedHeight(value: string) {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.hash || !embedUrlMatches(embedUrlFacts.spotify, url)) return undefined;
  const kind = url.pathname.split("/")[2] as keyof typeof spotifyEmbedHeights;
  return spotifyEmbedHeights[kind];
}

export function cmsEmbedFrameStyle(src: string, group: CmsEmbedGroup, extra = "") {
  const height = cmsEmbedHeight(src);
  const base = height === undefined
    ? `aspect-ratio:${group === "audio" ? "1 / 1" : "16 / 9"}`
    : `height:${height}px;aspect-ratio:auto;background-color:transparent`;
  return extra ? `${base};${extra}` : base;
}

function embedUrlMatches(fact: (typeof embedUrlFacts)[keyof typeof embedUrlFacts], url: URL) {
  if (!(fact.hosts as readonly string[]).includes(url.hostname) || !fact.path.test(url.pathname)) return false;
  if (fact.query === "empty") return url.search === "";
  const params = [...url.searchParams];
  const pair = params[0];
  return params.length === 1 && pair?.[0] === fact.query.name && fact.query.pattern.test(pair[1]);
}

type RichRef = Readonly<{ href: string; alt: string; width?: number; height?: number; target?: "_blank"; contentType?: string; byteSize?: number; poster?: string }>;
type Outline = { level: number };
type RichTextClasses = Readonly<{
  headings?: readonly string[];
  codeBlock?: string;
  caption?: string;
}>;
type RichRenderState = { image: boolean; classes?: RichTextClasses };

function richClassAttribute(value?: string) {
  return value ? ` class="${escapeHtml(value)}"` : "";
}

export function richTextHtml(value: unknown, payload?: RichTextSource, options?: { priorityImage?: boolean; pageUrl?: string; classes?: RichTextClasses }): string {
  const refs = referenceIndex(value, payload);
  const state: RichRenderState = { image: options?.priorityImage === true, classes: options?.classes };
  const pageUrl = options?.pageUrl ?? "";
  if (typeof value === "string") return paragraphs(value);
  if (Array.isArray(value)) return blocksHtml(value, refs, payload, { level: 1 }, state, pageUrl);
  const record = asRecord(value);
  if (!record) return "";
  if (Array.isArray(record.content)) return blocksHtml(record.content, refs, payload, { level: 1 }, state, pageUrl);
  return "";
}

function linkedHref(href: string, payload: RichTextSource | undefined, pageUrl: string) {
  return pageUrl ? withPreviewTicket(href, payload?.previewTicket ?? "", pageUrl) : href;
}

export function resolveEditorLink(value: unknown, payload: RichTextSource, pageUrl = "") {
  const source = asRecord(value);
  const link = source ? editorLinkReference(source, payload) : undefined;
  if (!link) return undefined;
  const href = linkedHref(localeHref(safeHref(link.href), payload), payload, pageUrl);
  return href ? { href, target: link.target } : undefined;
}

function editorLinkReference(source: Readonly<Record<string, unknown>>, payload: RichTextSource): RichRef | undefined {
  const reference = readString(source.reference);
  const role = publicStoredReferenceKind(reference);
  const entry = role === "module" ? findEntry(payload, readString(source.id), reference.slice(7)) : undefined;
  const asset = role === "asset" ? findAsset(payload, source) : undefined;
  const href = entry ? entryHref(entry, payload) : assetUrl(asset);
  return href ? {
    href,
    alt: entry ? entryTitle(entry.moduleKey, entry.fields) : asset?.title || "",
    ...(source.target === "_blank" ? { target: "_blank" } : {}),
  } : undefined;
}

function blocksHtml(values: readonly unknown[], refs: ReadonlyMap<string, RichRef>, payload: RichTextSource | undefined, outline: Outline, state: RichRenderState, pageUrl: string) {
  let html = "";
  for (let index = 0; index < values.length; index += 1) {
    const type = blockType(values[index]);
    if (type !== "bulletListItem" && type !== "numberedListItem" && type !== "checkListItem") {
      html += blockHtml(values[index], refs, payload, outline, state, pageUrl);
      continue;
    }
    const tag = type === "numberedListItem" ? "ol" : "ul";
    const attributes = type === "checkListItem" ? ' data-rich-checklist role="list"' : "";
    const items: string[] = [];
    while (index < values.length && blockType(values[index]) === type) {
      const record = asRecord(values[index]);
      const nested = Array.isArray(record?.children) ? blocksHtml(record.children, refs, payload, outline, state, pageUrl) : "";
      const mark = type === "checkListItem" ? `${checkIcon(asRecord(record?.props)?.checked === true)} ` : "";
      items.push(`<li${alignAttr(record)}>${mark}${inlineHtml(record?.content, refs, payload, pageUrl)}${nested}</li>`);
      index += 1;
    }
    index -= 1;
    html += `<${tag}${attributes}>${items.join("")}</${tag}>`;
  }
  return html;
}

function checkIcon(checked: boolean) {
  const tick = checked ? '<path d="m16 9-5.5 5.5L8 12"/>' : "";
  return `<svg data-rich-check role="img" viewBox="0 0 24 24" width="20" height="20"><title>${checked ? "☑" : "☐"}</title><g fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="18" x="3" y="3" rx="2"/>${tick}</g></svg>`;
}

function blockType(value: unknown) {
  return readString(asRecord(value)?.type);
}

function paragraphs(value: string): string {
  const text = value.trim();
  if (!text) return "";
  return text.split(/\n{2,}/).map((part) => `<p>${escapeHtml(part).replaceAll("\n", "<br>")}</p>`).join("");
}

function blockHtml(value: unknown, refs: ReadonlyMap<string, RichRef>, payload: RichTextSource | undefined, outline: Outline, state: RichRenderState, pageUrl: string): string {
  const record = asRecord(value);
  if (!record) return typeof value === "string" ? paragraphs(value) : "";
  const type = readString(record.type);
  const media = mediaHtml(type, record, refs, payload, state, pageUrl);
  if (media) return media;
  const inner = inlineHtml(record.content, refs, payload, pageUrl);
  const nested = Array.isArray(record.children) ? blocksHtml(record.children, refs, payload, outline, state, pageUrl) : "";
  const align = alignAttr(record);
  if (type === "heading") {
    const requested = headingLevel(record.props);
    const level = nextHeading(requested, outline);
    return `<h${level} data-rich-heading="${requested}"${richClassAttribute(state.classes?.headings?.[requested - 1])}${align}>${inner}</h${level}>`;
  }
  if (type === "quote") return `<blockquote${align}>${inner}${nested}</blockquote>`;
  if (type === "codeBlock") {
    const language = codeLanguage(asRecord(record.props)?.language);
    const className = language ? ` class="language-${language}"` : "";
    return `<pre${richClassAttribute(state.classes?.codeBlock)}><code${className}>${escapeHtml(plainInline(record.content))}</code></pre>`;
  }
  if (type === "divider") return "<hr>";
  if (type === "bulletListItem" || type === "numberedListItem" || type === "checkListItem") return `<li${align}>${inner}${nested}</li>`;
  if (type === "table") return tableHtml(record.content, refs, payload, state, pageUrl);
  if (type === "toggleListItem") return `<details${align}><summary>${inner}</summary>${nested}</details>`;
  if (type !== "paragraph" || (!inner && !nested)) return "";
  return `<p${align}>${inner}</p>${nested}`;
}

function mediaHtml(type: string, record: Readonly<Record<string, unknown>>, refs: ReadonlyMap<string, RichRef>, payload: RichTextSource | undefined, state: RichRenderState, pageUrl: string) {
  if (type !== "image" && type !== "video" && type !== "audio" && type !== "file") return "";
  const props = asRecord(record.props) ?? {};
  const resolved = refs.get(readString(props.referenceKey));
  const storedHref = localeHref(safeHref(typeof props.referenceKey === "string" ? resolved?.href ?? "" : readString(props.url)), payload);
  const href = type === "video" ? youtubePlaybackUrl(storedHref) || storedHref : storedHref;
  if (!href) return "";
  const alt = (resolved ? resolved.alt : readString(props.assetAlt)) || readString(props.caption) || readString(props.name) || "";
  const caption = readString(props.caption);
  const captionHtml = caption ? `<figcaption${richClassAttribute(state.classes?.caption)}>${escapeHtml(caption)}</figcaption>` : "";
  const frame = embedFrame(type, href, alt);
  if (frame) return `<figure>${frame}${captionHtml}</figure>`;
  const box = resolved ? countedBox(resolved.width, resolved.height) : countedBox(props.assetWidth, props.assetHeight);
  if (type === "image") {
    const priority = state.image;
    if (priority) state.image = false;
    return `<figure>${assetElementHtml({ kind: "image", src: href, alt, ...box }, { loading: priority ? "eager" : "lazy", ...(priority ? { fetchpriority: "high" as const } : {}) })}${captionHtml}</figure>`;
  }
  if (type === "video") {
    const poster = safeHref(resolved?.poster ?? "");
    return mediaFigure(assetElementHtml({
      kind: "video",
      src: href,
      alt,
      contentType: resolved?.contentType ?? "",
      ...box,
      ...(poster ? { poster } : {}),
    }), captionHtml);
  }
  if (type === "audio") {
    return mediaFigure(assetElementHtml({ kind: "audio", src: href, alt, title: alt, contentType: resolved?.contentType ?? "" }), captionHtml);
  }
  const fileHref = linkedHref(href, payload, pageUrl);
  const name = collectText(record.content).trim() || alt || fileHref;
  return fileCardHtml(fileCard({
    href: fileHref,
    name,
    contentType: resolved?.contentType ?? "",
    src: href,
    byteSize: resolved?.byteSize,
    external: !fileHref.startsWith("/"),
  }));
}

function mediaFigure(inner: string, captionHtml: string) {
  return captionHtml ? `<figure>${inner}${captionHtml}</figure>` : inner;
}

function embedFrame(type: string, href: string, title: string) {
  if (type !== "video" && type !== "audio") return "";
  const group = cmsEmbedGroup(href);
  if (!group) return "";
  return assetElementHtml({ kind: "embed", src: href, title: title || type, group }, { loading: "lazy" });
}

function dimension(value: unknown) {
  const count = Number(value);
  return Number.isInteger(count) && count > 0 && count <= 8000 ? String(count) : "";
}

function countedBox(width: unknown, height: unknown) {
  const boxWidth = dimension(width);
  const boxHeight = dimension(height);
  return boxWidth && boxHeight ? { width: Number(boxWidth), height: Number(boxHeight) } : {};
}

function tableHtml(value: unknown, refs: ReadonlyMap<string, RichRef>, payload: RichTextSource | undefined, state: RichRenderState, pageUrl: string) {
  const rows = asRecord(value)?.rows;
  if (!Array.isArray(rows)) return "";
  const body = rows.flatMap((row) => {
    const cells = asRecord(row)?.cells;
    if (!Array.isArray(cells)) return [];
    const rendered = cells.map((cell) => {
      const record = asRecord(cell);
      if (!record || !Array.isArray(record.content)) return "";
      const props = asRecord(record?.props) ?? {};
      const tag = props.header === true ? "th" : "td";
      const span = spanAttr("colspan", props.colspan) + spanAttr("rowspan", props.rowspan);
      return `<${tag}${span}${alignAttr(record)}>${cellHtml(record.content, refs, payload, state, pageUrl)}</${tag}>`;
    }).join("");
    return [`<tr>${rendered}</tr>`];
  }).join("");
  return body ? `<div data-rich-table tabindex="0"><table>${body}</table></div>` : "";
}

const cellMediaTypes = new Set(["image", "video", "audio", "file"]);
const cellBlockTypes = new Set(["table", "quote", "bulletListItem", "numberedListItem", "checkListItem", "toggleListItem"]);

function cellHtml(value: readonly unknown[], refs: ReadonlyMap<string, RichRef>, payload: RichTextSource | undefined, state: RichRenderState, pageUrl: string) {
  let html = "";
  const inlines: unknown[] = [];
  const blocks: unknown[] = [];
  const flushInlines = () => {
    if (!inlines.length) return;
    html += inlineHtml(inlines, refs, payload, pageUrl);
    inlines.length = 0;
  };
  const flushBlocks = () => {
    if (!blocks.length) return;
    html += blocksHtml(blocks, refs, payload, { level: 1 }, state, pageUrl);
    blocks.length = 0;
  };
  for (const item of value) {
    const record = asRecord(item);
    const type = readString(record?.type);
    if (record && (cellMediaTypes.has(type) || cellBlockTypes.has(type))) {
      flushInlines();
      blocks.push(item);
      continue;
    }
    flushBlocks();
    inlines.push(item);
  }
  flushInlines();
  flushBlocks();
  return html;
}

function inlineHtml(value: unknown, refs: ReadonlyMap<string, RichRef>, payload: RichTextSource | undefined, pageUrl: string): string {
  if (typeof value === "string") return escapeHtml(value);
  if (Array.isArray(value)) return value.map((item) => inlineNode(item, refs, payload, pageUrl)).join("");
  return inlineNode(value, refs, payload, pageUrl);
}

function inlineNode(value: unknown, refs: ReadonlyMap<string, RichRef>, payload: RichTextSource | undefined, pageUrl: string): string {
  if (typeof value === "string") return escapeHtml(value);
  const record = asRecord(value);
  if (!record) return "";
  if (record.type === "link") {
    const resolved = refs.get(readString(record.referenceKey));
    const href = linkedHref(localeHref(safeHref(typeof record.referenceKey === "string" ? resolved?.href ?? "" : readString(record.href)), payload), payload, pageUrl);
    const content = inlineHtml(record.content, refs, payload, pageUrl);
    const target = (typeof record.referenceKey === "string" ? resolved?.target : record.target) === "_blank" ? ' target="_blank" rel="noopener noreferrer"' : "";
    const body = content.trim() ? content : escapeHtml(href);
    return href ? `<a href="${escapeHtml(href)}"${target}>${body}</a>` : content;
  }
  if (record.type === "text" && typeof record.text === "string") return styledText(escapeHtml(record.text).replaceAll("\n", "<br>"), record.styles);
  return "";
}

function styledText(value: string, styles: unknown) {
  const record = asRecord(styles);
  if (!record) return value;
  let html = value;
  if (record.code === true) html = `<code>${html}</code>`;
  if (record.bold === true) html = `<strong>${html}</strong>`;
  if (record.italic === true) html = `<em>${html}</em>`;
  if (record.strike === true) html = `<s>${html}</s>`;
  if (record.underline === true) html = `<u>${html}</u>`;
  const color = cssColor(record.textColor);
  const background = cssColor(record.backgroundColor);
  const size = cssSize(record.fontSize);
  const style = [color ? `color:${color}` : "", background ? `background-color:${background}` : "", size ? `font-size:${size}` : ""].filter(Boolean).join(";");
  return style ? `<span style="${style}">${html}</span>` : html;
}

function cssColor(value: unknown) {
  const text = readString(value).trim();
  if (/^#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(text)) return text;
  if (/^rgba?\(\s*(?:\d{1,3}\s*,\s*){2}\d{1,3}(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\)$/.test(text)) return text.replaceAll(/\s+/g, "");
  return "";
}

function cssSize(value: unknown) {
  const text = readString(value).trim();
  return /^\d{1,3}(?:\.\d+)?(?:px|rem|em|%)$/.test(text) ? text : "";
}

function alignAttr(value: unknown) {
  const align = readString(asRecord(asRecord(value)?.props)?.textAlign);
  return align === "left" || align === "center" || align === "right" || align === "justify" ? ` style="text-align:${align}"` : "";
}

function spanAttr(name: string, value: unknown) {
  const count = Number(value);
  return Number.isInteger(count) && count > 1 && count <= 100 ? ` ${name}="${count}"` : "";
}

const richReferenceReaders = {
  asset(refs: Map<string, RichRef>, payload: RichTextSource, source: Readonly<Record<string, unknown>>, key: string) {
    const asset = findAsset(payload, source);
    if (asset) refs.set(key, {
      href: assetUrl(asset),
      alt: asset.alt,
      ...(asset.width === undefined ? {} : { width: asset.width }),
      ...(asset.height === undefined ? {} : { height: asset.height }),
      ...(asset.contentType ? { contentType: asset.contentType } : {}),
      ...(asset.byteSize === undefined ? {} : { byteSize: asset.byteSize }),
      ...(asset.poster?.url ? { poster: asset.poster.url } : {}),
    });
  },
  module(refs: Map<string, RichRef>, payload: RichTextSource, source: Readonly<Record<string, unknown>>, key: string) {
    const entry = findEntry(payload, readString(source.id), readString(source.reference).slice(7));
    if (entry) refs.set(key, { href: entryHref(entry, payload), alt: entryTitle(entry.moduleKey, entry.fields) });
  },
  survey() {},
  other() {},
} satisfies Record<PublicStoredReferenceKind, (refs: Map<string, RichRef>, payload: RichTextSource, source: Readonly<Record<string, unknown>>, key: string) => void>;

function referenceIndex(value: unknown, payload: RichTextSource | undefined) {
  const refs = new Map<string, RichRef>();
  const references = asRecord(value)?.references;
  if (!payload || !Array.isArray(references)) return refs;
  for (const item of references) {
    const row = asRecord(item);
    const key = readString(row?.key);
    if (!row || !key) continue;
    if (row.type === "link") {
      const source = asRecord(row.value);
      const link = source ? editorLinkReference(source, payload) : undefined;
      if (link) refs.set(key, link);
    } else {
      richReferenceReaders[publicStoredReferenceKind(readString(row.reference))](refs, payload, row, key);
    }
  }
  return refs;
}

function plainInline(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(plainInline).join("");
  const record = asRecord(value);
  if (!record) return "";
  if (typeof record.text === "string") return record.text;
  return plainInline(record.content);
}

function codeLanguage(value: unknown) {
  const text = readString(value).trim();
  return /^[A-Za-z0-9_+-]{1,32}$/.test(text) ? text : "";
}

function headingLevel(value: unknown): number {
  const record = asRecord(value);
  const level = Number(record?.level);
  if (Number.isInteger(level) && level >= 1 && level <= 6) return level;
  return 2;
}

function nextHeading(requested: number, outline: Outline) {
  const body = Math.max(requested, 2);
  const level = body > outline.level + 1 ? outline.level + 1 : body;
  outline.level = level;
  return level;
}

function collectText(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(collectText).filter(Boolean).join(" ");
  const record = asRecord(value);
  if (!record) return "";
  return [record.text, record.content, record.children].map(collectText).filter(Boolean).join(" ");
}

export function escapeHtml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

export function safeHref(value: string): string {
  const href = value.trim();
  if (!href || href.length > 2048 || /[\u0000-\u001f\u007f]/.test(href)) return "";
  if (href.startsWith("/") && !href.startsWith("//")) return sameSitePath(href) ? href : "";
  if (href.startsWith("#")) return href;
  if (/^(?:mailto:|tel:)/i.test(href)) return href;
  return httpsAddress(href);
}
