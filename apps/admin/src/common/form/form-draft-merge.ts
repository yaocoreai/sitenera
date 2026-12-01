import { normalizeFormFieldPath, readFormPath, withFormPathValue } from "@admin/common/form/form-path";
import { formListIndexId } from "@admin/common/form/object/form-list-index";
import type { FormObjectValue } from "@admin/common/form/types";

const missingDraftValue = Symbol("missing draft value");

function serializeFormObjectDraft(value: unknown): string {
  try {
    return JSON.stringify(value ?? {});
  } catch {
    return "";
  }
}

function isPlainDraftObject(value: unknown): value is FormObjectValue {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

export function sameFormObjectDraftValue(before: unknown, after: unknown, seen = new WeakMap<object, WeakSet<object>>()): boolean {
  if (Object.is(before, after)) return true;
  if (!before || !after || typeof before !== "object" || typeof after !== "object") return false;
  if (Array.isArray(before) || Array.isArray(after)) {
    if (!Array.isArray(before) || !Array.isArray(after) || before.length !== after.length) return false;
  } else if (!isPlainDraftObject(before) || !isPlainDraftObject(after)) {
    return serializeFormObjectDraft(before) === serializeFormObjectDraft(after);
  }
  const visited = seen.get(before) ?? new WeakSet<object>();
  if (visited.has(after)) return true;
  visited.add(after);
  seen.set(before, visited);
  const keys = Object.keys(before);
  const left = before as Record<string, unknown>;
  const right = after as Record<string, unknown>;
  return keys.length === Object.keys(after).length
    && keys.every((key) => Object.hasOwn(right, key) && sameFormObjectDraftValue(left[key], right[key], seen));
}

export function mergeFormObjectDraftChanges(
  current: FormObjectValue,
  before: FormObjectValue,
  draft: FormObjectValue,
  changedPaths: ReadonlySet<string> = new Set(),
): FormObjectValue {
  if (changedPaths.size) {
    let rebuilt = before;
    let merged = current;
    for (const path of changedPaths) {
      const previous = readFormPath(before, path);
      const next = readFormPath(draft, path);
      if (sameFormObjectDraftValue(previous, next)) continue;
      rebuilt = withFormPathValue(rebuilt, path, next);
      const target = resolveFormDraftPath(before, current, path);
      if (target === undefined) continue;
      const live = readFormPath(merged, target, missingDraftValue);
      const value = mergeChangedFormDraftValue(live, previous, next);
      if (!Object.is(value, live)) merged = withFormPathValue(merged, target, value);
    }
    if (sameFormObjectDraftValue(rebuilt, draft)) return merged;
  }
  return mergeObjectDraftBranches(current, before, draft);
}

export function resolveFormDraftPath(
  before: FormObjectValue,
  current: FormObjectValue,
  path: string,
  rebaseArrayIndexes = true,
): string | undefined {
  let previous: unknown = before;
  let live: unknown = current;
  const resolved: string[] = [];
  for (const part of normalizeFormFieldPath(path).split(".")) {
    let segment = part;
    if (Array.isArray(previous)) {
      if (!Array.isArray(live)) return undefined;
      if (rebaseArrayIndexes && /^(0|[1-9]\d*)$/.test(part)) {
        const index = locateStoredDraftItem(previous, Number(part), live);
        if (index === undefined) return undefined;
        segment = String(index);
      }
    } else if (isPlainDraftObject(previous) && !isPlainDraftObject(live)) {
      return undefined;
    }
    resolved.push(segment);
    previous = readFormPath(previous, part);
    live = readFormPath(live, segment);
  }
  return resolved.join(".");
}

export type FormDraftConflictPolicy = 'draft' | 'current';

function mergeObjectDraftBranches(
  current: FormObjectValue, before: FormObjectValue, draft: FormObjectValue, conflictPolicy: FormDraftConflictPolicy = 'draft',
): FormObjectValue {
  let merged = current;
  for (const key of new Set([...Object.keys(before), ...Object.keys(draft)])) {
    const existed = Object.hasOwn(before, key);
    const present = Object.hasOwn(draft, key);
    const previous = before[key];
    const live = Object.hasOwn(current, key) ? current[key] : missingDraftValue;
    let next = draft[key];
    if (existed && present) {
      if (sameFormObjectDraftValue(previous, next)) continue;
      next = mergeChangedFormDraftValue(live, previous, next, conflictPolicy);
      if (Object.is(next, live)) continue;
    } else if (conflictPolicy === 'current' && !sameFormObjectDraftValue(live, existed ? previous : missingDraftValue)) {
      continue;
    }
    if (merged === current) merged = { ...current };
    if (present) {
      Object.defineProperty(merged, key, { value: next, enumerable: true, configurable: true, writable: true });
    } else {
      delete merged[key];
    }
  }
  return merged;
}

function isDraftRecordList(value: unknown[]): value is FormObjectValue[] {
  return value.findIndex((item) => !isPlainDraftObject(item)) === -1;
}

function wrapStoredDraftItems(values: unknown[]): FormObjectValue[] {
  return Array.from(values, (value, index) => Object.hasOwn(values, index) ? { value } : {});
}

function locateStoredDraftItem(before: unknown[], index: number, current: unknown[]): number | undefined {
  if (!Object.hasOwn(before, index)) return undefined;
  const target = isDraftRecordList(before) && isDraftRecordList(current)
    ? locateFormListItem(before, index, current)
    : locateFormListItem(wrapStoredDraftItems(before), index, wrapStoredDraftItems(current));
  return target !== undefined && Object.hasOwn(current, target) ? target : undefined;
}

function getListChanges(baseline: FormObjectValue[], rows: FormObjectValue[]) {
  const retained = new Map<number, number>();
  const added = new Map<number, number[]>();
  let pending: number[] = [];
  let lastSource = -1;
  let reordered = false;
  for (const [index, row] of rows.entries()) {
    const matches = (item: FormObjectValue, source: number) => sameListItemAt(row, index, item, source, "id");
    const source = baseline.findIndex(matches);
    if (source < 0) {
      pending.push(index);
      continue;
    }
    if (retained.has(source) || source !== baseline.findLastIndex(matches)) return undefined;
    if (source < lastSource) reordered = true;
    retained.set(source, index);
    if (pending.length) added.set(source, pending);
    pending = [];
    lastSource = source;
  }
  if (retained.size !== Math.min(baseline.length, rows.length) || (reordered && retained.size !== baseline.length)) return undefined;
  if (pending.length) added.set(baseline.length, pending);
  return { retained, added, reordered };
}

function mergeIndependentListChanges(
  current: unknown[], before: unknown[], draft: unknown[], conflictPolicy: FormDraftConflictPolicy,
): unknown[] | undefined {
  if ([before, current, draft].some((list) => list.findIndex((_, index) => !Object.hasOwn(list, index)) !== -1)) {
    return undefined;
  }
  const records = isDraftRecordList(before) && isDraftRecordList(current) && isDraftRecordList(draft);
  const baseline = records ? before : wrapStoredDraftItems(before);
  const incoming = records ? current : wrapStoredDraftItems(current);
  const edits = records ? draft : wrapStoredDraftItems(draft);
  const remote = getListChanges(baseline, incoming);
  const local = getListChanges(baseline, edits);
  if (!remote || !local) return undefined;
  const numbered = records && [baseline, incoming, edits].every((list) =>
    list.every((row, index) => row.id === formListIndexId(index)));
  const merged: unknown[] = [];
  const useLocalOrder = local.reordered && (!remote.reordered || conflictPolicy === 'draft');
  const order = useLocalOrder ? local.retained : remote.reordered ? remote.retained : baseline;
  const sources = [...order.keys(), baseline.length];
  for (const source of sources) {
    const incomingAdditions = remote.added.get(source) ?? [];
    const unmatched = new Set(incomingAdditions);
    for (const index of incomingAdditions) merged.push(current[index]);
    for (const index of local.added.get(source) ?? []) {
      const shared = incomingAdditions.find((candidate) => unmatched.has(candidate)
        && sameListItemAt(edits[index]!, index, incoming[candidate]!, candidate, "id"));
      if (shared === undefined) merged.push(draft[index]);
      else unmatched.delete(shared);
    }
    const target = remote.retained.get(source);
    if (target !== undefined && local.retained.has(source)) merged.push(current[target]);
  }
  return numbered ? merged.map((row, index) => ({ ...(row as FormObjectValue), id: formListIndexId(index) })) : merged;
}

function mergeDraftListStructure(
  current: unknown[], before: unknown[], draft: unknown[], conflictPolicy: FormDraftConflictPolicy,
): unknown[] {
  const keepCurrent = conflictPolicy === 'current';
  if (current.length !== before.length || draft.length !== before.length) {
    const merged = mergeIndependentListChanges(current, before, draft, conflictPolicy);
    if (merged) return merged;
    if (current.length !== before.length) return keepCurrent ? current : draft;
  }
  if (sameFormObjectDraftValue(current, before)) return draft;
  const records = isDraftRecordList(before) && isDraftRecordList(draft);
  const baseline = records ? before : wrapStoredDraftItems(before);
  const edits = records ? draft : wrapStoredDraftItems(draft);
  const localMoves = before.length === draft.length ? findConfirmedListMoves(baseline, edits, "id") : undefined;
  const localReordered = localMoves && localMoves.size > 0 && hasOnlyClosedListMoves(localMoves);
  const retained = new Set<number>();
  let merged = draft;
  for (let index = 0; index < edits.length; index += 1) {
    if (!Object.hasOwn(draft, index)) {
      if (keepCurrent) return current;
      continue;
    }
    const local = edits[index]!;
    const matches = (item: FormObjectValue, position: number) => sameListItemAt(local, index, item, position, "id");
    const match = baseline.findIndex(matches);
    const editedInPlace = match < 0 && localReordered && locateStoredDraftItem(before, index, draft) === index;
    if (match < 0 && !editedInPlace) continue;
    const source = editedInPlace ? index : match;
    const original = baseline[source]!;
    if (!editedInPlace) {
      if (source !== baseline.findLastIndex(matches)) continue;
      const matchesOriginal = (row: FormObjectValue, position: number) => sameListItemAt(original, source, row, position, "id");
      if (edits.findIndex(matchesOriginal) !== index || edits.findLastIndex(matchesOriginal) !== index) continue;
    }
    const target = locateStoredDraftItem(before, source, current);
    if (target !== source) continue;
    if (keepCurrent) retained.add(source);
    const live = current[target];
    if (sameListItemAt(original, source, records && isPlainDraftObject(live) ? live : { value: live }, target, "id")) continue;
    if (merged === draft) merged = draft.slice();
    if (editedInPlace) {
      merged[index] = mergeChangedFormDraftValue(live, before[source], draft[index], conflictPolicy);
    } else {
      merged[index] = records && source !== index && local.id === formListIndexId(index)
        && original.id === formListIndexId(source) && isPlainDraftObject(live)
        ? { ...live, id: local.id }
        : live;
    }
  }
  if (keepCurrent && (retained.size !== Math.min(before.length, draft.length)
    || before.some((value, index) => !retained.has(index) && !sameFormObjectDraftValue(value, current[index])))) return current;
  return merged;
}

export function mergeChangedFormDraftValue(
  current: unknown, before: unknown, draft: unknown, conflictPolicy: FormDraftConflictPolicy = 'draft',
): unknown {
  const keepCurrent = conflictPolicy === 'current';
  if (keepCurrent && sameFormObjectDraftValue(current, before)) return draft;
  if (isPlainDraftObject(before) && isPlainDraftObject(draft)) {
    return isPlainDraftObject(current) ? mergeObjectDraftBranches(current, before, draft, conflictPolicy) : current;
  }
  if (!Array.isArray(before) || !Array.isArray(draft)) return keepCurrent ? current : draft;
  if (!Array.isArray(current)) return current;
  if (before.length !== draft.length) return mergeDraftListStructure(current, before, draft, conflictPolicy);

  let merged = current;
  for (let index = 0; index < before.length; index += 1) {
    if (Object.hasOwn(before, index) !== Object.hasOwn(draft, index)) return keepCurrent ? current : draft;
    const previous = before[index];
    const edited = draft[index];
    if (sameFormObjectDraftValue(previous, edited)) continue;
    if (locateStoredDraftItem(before, index, draft) !== index) return mergeDraftListStructure(current, before, draft, conflictPolicy);
    const target = locateStoredDraftItem(before, index, current);
    if (target === undefined) continue;
    const live = current[target];
    const row = mergeChangedFormDraftValue(live, previous, edited, conflictPolicy);
    if (Object.is(row, live)) continue;
    if (merged === current) merged = current.slice();
    merged[target] = row;
  }
  return merged;
}

function sameListItemAt(
  before: FormObjectValue,
  beforeIndex: number,
  after: FormObjectValue,
  afterIndex: number,
  idKey: string,
) {
  if (before === after) return true;
  if (before[idKey] === formListIndexId(beforeIndex) && after[idKey] === formListIndexId(afterIndex)) {
    return sameFormObjectDraftValue({ ...before, [idKey]: undefined }, { ...after, [idKey]: undefined });
  }
  return sameFormObjectDraftValue(before, after);
}

function findUniqueListMatch(before: readonly FormObjectValue[], index: number, after: readonly FormObjectValue[], idKey: string) {
  const selected = before[index]!;
  const matches = (item: FormObjectValue, itemIndex: number) => sameListItemAt(selected, index, item, itemIndex, idKey);
  const matching = after.findIndex(matches);
  return matching >= 0 && matching === after.findLastIndex(matches)
    && before.findIndex(matches) === before.findLastIndex(matches) ? matching : undefined;
}

function findConfirmedListMoves(before: readonly FormObjectValue[], after: readonly FormObjectValue[], idKey: string) {
  const moves = new Map<number, number>();
  before.forEach((item, index) => {
    const inPlace = after[index];
    if (inPlace && sameListItemAt(item, index, inPlace, index, idKey)) return;
    const matching = findUniqueListMatch(before, index, after, idKey);
    if (matching !== undefined) moves.set(index, matching);
  });
  return moves;
}

function isClosedListMove(moves: ReadonlyMap<number, number>, index: number) {
  const seen = new Set([index]);
  let next = moves.get(index);
  while (next !== undefined && !seen.has(next)) {
    seen.add(next);
    next = moves.get(next);
  }
  return next === index;
}

function hasOnlyClosedListMoves(moves: ReadonlyMap<number, number>) {
  const destinations = new Set(moves.values());
  return destinations.size === moves.size && [...destinations].every((position) => moves.has(position));
}

export function hasFormDraftListStructureChange(before: unknown[], after: unknown[]) {
  if (before.length !== after.length) return true;
  const records = isDraftRecordList(before) && isDraftRecordList(after);
  const moves = findConfirmedListMoves(records ? before : wrapStoredDraftItems(before), records ? after : wrapStoredDraftItems(after), 'id');
  return moves.size > 0 && hasOnlyClosedListMoves(moves);
}

export function locateFormListItem(
  before: readonly FormObjectValue[],
  index: number,
  after: readonly FormObjectValue[],
  idKey = "id",
): number | undefined {
  const selected = before[index];
  const atIndex = after[index];
  if (!selected) return undefined;
  if (atIndex === selected) return index;

  const reference = after.indexOf(selected);
  if (reference >= 0 && reference === after.lastIndexOf(selected)) return reference;
  if (atIndex && before.length === after.length && sameListItemAt(selected, index, atIndex, index, idKey)) return index;

  const matching = findUniqueListMatch(before, index, after, idKey);
  if (before.length !== after.length) return matching;
  if (matching !== undefined) {
    return isClosedListMove(findConfirmedListMoves(before, after, idKey), index) ? matching : undefined;
  }
  if (!atIndex) return undefined;
  if (before.some((item, itemIndex) => itemIndex !== index && sameListItemAt(item, itemIndex, atIndex, index, idKey))) return undefined;
  return hasOnlyClosedListMoves(findConfirmedListMoves(before, after, idKey)) ? index : undefined;
}

