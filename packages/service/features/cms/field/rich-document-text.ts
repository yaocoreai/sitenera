const richTextKeys = ["text", "content", "children", "rows", "cells"] as const;

export function richDocumentText(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return "";
  const content = (value as { content?: unknown }).content;
  if (!Array.isArray(content)) return "";
  return readText(content).replace(/\s+/g, " ").trim();
}

function readText(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(readText).filter(Boolean).join(" ");
  if (!value || typeof value !== "object") return "";
  const record = value as Record<string, unknown>;
  return richTextKeys.flatMap((key) => record[key] == null ? [] : [readText(record[key])]).filter(Boolean).join(" ");
}

const listTypes = new Set(["bulletListItem", "numberedListItem", "checkListItem"]);

export function richDocumentLists(value: unknown) {
  const content = (value as { content?: unknown } | null)?.content;
  if (!Array.isArray(content)) return [];
  const lists: { introduction: string; items: string[] }[] = [];
  let previous = "";
  let introduction = "";
  let current: string[] | undefined;
  for (const block of content) {
    const text = readText(block).replace(/\s+/g, " ").trim();
    if (listTypes.has(block?.type)) {
      if (!current) {
        current = [];
        lists.push({ introduction: [previous, introduction].filter(Boolean).join(" "), items: current });
      }
      if (text) current.push(text);
    } else {
      if (current || block?.type === "divider") previous = "";
      else previous = introduction;
      introduction = text;
      current = undefined;
    }
  }
  return lists;
}
