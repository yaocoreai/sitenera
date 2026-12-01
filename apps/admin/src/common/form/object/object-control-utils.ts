import { arrayMove } from '@dnd-kit/sortable';
import type { ReactNode } from "react";

import { readFormPath } from '@admin/common/form/form-path';
import { formListIndexId } from '@admin/common/form/object/form-list-index';
import type { FormObjectSummaryImage, FormObjectSummaryValue, FormObjectValue } from '@admin/common/form/types';

export { assignFormArrayItemIds, formListIndexId } from '@admin/common/form/object/form-list-index';

const objectEditorTitleLimit = 80;

export function objectEditorTitle(title: unknown, label: string) {
  const line = typeof title === "string" ? title.trim().split(/\s*\n\s*/)[0]?.trim() ?? "" : "";
  if (!line) return { text: label, literal: false };
  const text = line.length <= objectEditorTitleLimit ? line : `${line.slice(0, objectEditorTitleLimit - 1).trimEnd()}…`;
  return { text, literal: true };
}

export function objectEditorFrameTitle(title: unknown, label: string) {
  const text = objectEditorTitle(title, label);
  if (typeof title === "string" || !title) {
    return { title: text.text, breadcrumbLabel: text.text, literal: text.literal };
  }
  return { title: title as ReactNode, breadcrumbLabel: label, literal: false };
}

export function sameFormObjectSummary(current: FormObjectSummaryValue, next: FormObjectSummaryValue) {
  return current.title === next.title
    && current.description === next.description
    && current.icon === next.icon
    && current.media === next.media
    && sameSummaryImage(current.image, next.image);
}

function sameSummaryImage(current: FormObjectSummaryImage | undefined, next: FormObjectSummaryImage | undefined) {
  if (current === next) return true;
  if (!current || !next || typeof current === "string" || typeof next === "string") return false;
  return current.src === next.src && current.alt === next.alt;
}

export function isFormObjectValue(value: unknown): value is FormObjectValue {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function normalizeFormObjectValue(value: unknown): FormObjectValue {
  return isFormObjectValue(value) ? value : {};
}

const undefinedDraft = Symbol("undefined draft");

export function formObjectFieldPiece(value: unknown) {
  return value !== null && typeof value === "object" ? value : JSON.stringify(value) ?? undefinedDraft;
}

export function normalizeFormArrayValue(value: unknown): FormObjectValue[] {
  return Array.isArray(value) ? value.filter(isFormObjectValue) : [];
}

export function findFormObjectStorageIndex(items: readonly unknown[], index: number) {
  let visibleIndex = 0;
  for (let storedIndex = 0; storedIndex < items.length; storedIndex += 1) {
    if (!isFormObjectValue(items[storedIndex])) continue;
    if (visibleIndex === index) return storedIndex;
    visibleIndex += 1;
  }
  return undefined;
}

export function normalizeFormArrayLimit(limit: unknown): number | undefined {
  return typeof limit === 'number' && Number.isFinite(limit)
    ? Math.max(1, Math.trunc(limit))
    : undefined;
}

export function moveFormArrayItem(
  items: FormObjectValue[],
  from: number,
  to: number,
): FormObjectValue[] {
  if (from < 0 || to < 0 || from >= items.length || to >= items.length || from === to) {
    return items;
  }

  return arrayMove(items, from, to);
}

export function commitFormArrayDraft(
  items: FormObjectValue[],
  itemIds: string[],
  activeId: string | null,
  draft: FormObjectValue | undefined,
): FormObjectValue[] {
  if (!activeId || !draft) return items;

  const activeIndex = itemIds.indexOf(activeId);
  if (activeIndex < 0 || activeIndex >= items.length) return items;

  return items.map((item, index) => (index === activeIndex ? draft : item));
}

export function nextFormArrayItemId(items: readonly unknown[]) {
  return formListIndexId(items.length);
}

export function numberFormArrayItems<T extends FormObjectValue>(items: readonly T[]): T[] {
  if (!items.some((item) => Object.hasOwn(item, "id"))) return [...items];
  let rewritten = false;
  const next = items.map((item, index) => {
    const id = formListIndexId(index);
    if (item.id === id) return item;
    rewritten = true;
    return { ...item, id };
  });
  return rewritten ? next : items as T[];
}

export function ensureFormArrayItemIdentity(
  value: FormObjectValue,
  siblings: readonly FormObjectValue[] = [],
): FormObjectValue {
  if (!Object.hasOwn(value, "id")) return value;
  return { ...value, id: formListIndexId(siblings.length) };
}

export function copyFormArrayItem(
  value: FormObjectValue,
  siblings: readonly FormObjectValue[] = [],
): FormObjectValue {
  const copied = structuredClone(normalizeFormObjectValue(value));
  if (!Object.hasOwn(copied, "id")) return copied;
  return { ...copied, id: formListIndexId(siblings.length) };
}

export function mergeFormArrayItemDraft(
  current: FormObjectValue,
  next: FormObjectValue,
): FormObjectValue {
  if (!Object.hasOwn(current, "id")) return next;
  return { ...next, id: current.id };
}

export function formArrayLiveLeaf(
  index: number,
  changedName: string | undefined,
  domainItem: FormObjectValue | undefined,
  storedItem: unknown,
  transformsItem: boolean,
) {
  if (!changedName || transformsItem) return { path: String(index), value: storedItem };
  return {
    path: `${index}.${changedName}`,
    value: readFormPath(domainItem, changedName),
  };
}
