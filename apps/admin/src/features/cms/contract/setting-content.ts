import { isCmsEditorDocument } from "./editor-document.ts";

const markdownLinkPattern = /\[([^\]\n]+)\]\(([^)\s]+)\)/g;
const paragraphSettingKey = /^__paragraph_\d+$/;
const cleanParagraphValues = new WeakSet<object>();

export function omitStoredParagraphValues(value: unknown): unknown {
  if (!value || typeof value !== "object") return value;
  if (cleanParagraphValues.has(value)) return value;
  const cleaned = omitParagraphTree(value);
  if (cleaned && typeof cleaned === "object") cleanParagraphValues.add(cleaned);
  return cleaned;
}

function omitParagraphTree(value: object): unknown {
  if (!Array.isArray(value) && isCmsEditorDocument(value)) return omitEditorDocument(value as Record<string, unknown>);
  if (Array.isArray(value)) {
    let next: unknown[] | undefined;
    for (let index = 0; index < value.length; index += 1) {
      const item = value[index];
      const child = omitStoredParagraphValues(item);
      if (next) next.push(child);
      else if (child !== item) next = [...value.slice(0, index), child];
    }
    return next ?? value;
  }
  const record = value as Record<string, unknown>;
  let next: Record<string, unknown> | undefined;
  for (const key in record) {
    if (!Object.hasOwn(record, key)) continue;
    const child = record[key];
    if (paragraphSettingKey.test(key)) {
      next ??= { ...record };
      delete next[key];
      continue;
    }
    const cleaned = omitStoredParagraphValues(child);
    if (cleaned === child) continue;
    next ??= { ...record };
    next[key] = cleaned;
  }
  return next ?? record;
}

function omitEditorDocument(document: Record<string, unknown>) {
  let next: Record<string, unknown> | undefined;
  for (const key in document) {
    if (!Object.hasOwn(document, key) || !paragraphSettingKey.test(key)) continue;
    next ??= { ...document };
    delete next[key];
  }
  return next ?? document;
}

export function omitParagraphContentJson(json: string) {
  const parsed = JSON.parse(json) as unknown;
  const cleaned = omitStoredParagraphValues(parsed);
  return cleaned === parsed ? json : JSON.stringify(cleaned);
}

export type SettingContentPart =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "link"; readonly text: string; readonly href: string };

export function isParagraphSetting<T extends { type: string }>(setting: T): setting is T & { type: "paragraph"; content: string } {
  return setting.type === "paragraph";
}

/** Split paragraph content into text and Markdown links. Unsafe URLs stay as text. */
export function parseSettingContent(content: string): readonly SettingContentPart[] {
  const parts: SettingContentPart[] = [];
  let cursor = 0;
  for (const match of content.matchAll(markdownLinkPattern)) {
    const start = match.index;
    if (start === undefined) continue;
    if (start > cursor) parts.push({ type: "text", text: content.slice(cursor, start) });
    const href = settingContentHref(match[2]);
    parts.push(href ? { type: "link", text: match[1], href } : { type: "text", text: match[0] });
    cursor = start + match[0].length;
  }
  if (cursor < content.length) parts.push({ type: "text", text: content.slice(cursor) });
  return parts;
}

/** http, https, and mailto only. Credentials and other protocols are dropped. */
export function settingContentHref(value: string): string | undefined {
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:" && url.protocol !== "mailto:") return undefined;
    if (url.username || url.password) return undefined;
    return url.href;
  } catch {
    return undefined;
  }
}
