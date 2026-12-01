import type { FormObjectValue } from '@admin/common/form/types';
import { locateFormListItem } from '@admin/common/form/form-draft-merge';
import { formListIndexId } from '@admin/common/form/object/form-list-index';
import { findFormObjectStorageIndex, isFormObjectValue } from '@admin/common/form/object/object-control-utils';

export function normalizeFormTreeValue(value: unknown): FormObjectValue[] {
  if (!Array.isArray(value)) return [];
  if (value.findIndex((node) => !isFormObjectValue(node)) === -1) return value;
  return value.filter(isFormObjectValue);
}

export function getFormTreeChildren(node: FormObjectValue) {
  return normalizeFormTreeValue(node.children);
}

export function getFormTreeNodeId(node: FormObjectValue, idKey = 'id') {
  const value = node[idKey];
  return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
}

export function numberFormTreeNodes(nodes: readonly FormObjectValue[], idKey = 'id'): FormObjectValue[] {
  if (nodes.length === 0) return nodes as FormObjectValue[];
  let rewritten = false;
  const next = nodes.map((node, index) => {
    const children = getFormTreeChildren(node);
    const numberedChildren = numberFormTreeNodes(children, idKey);
    const sameChildren = numberedChildren.length === children.length && numberedChildren.every((child, childIndex) => child === children[childIndex]);
    if (node[idKey] === formListIndexId(index) && sameChildren) return node;
    rewritten = true;
    return { ...node, [idKey]: formListIndexId(index), children: numberedChildren };
  });
  return rewritten ? next : nodes as FormObjectValue[];
}

export function formTreeAddress(parentAddress: string | null, index: number) {
  const local = formListIndexId(index);
  return parentAddress ? `${parentAddress}.${local}` : local;
}

export function formTreeBindPath(address: string) {
  return address.split('.').join('.children.');
}

export function formTreeValuePath(value: unknown, address: string, fieldName?: string) {
  const indexes = addressIndexes(address);
  if (!validIndexes(indexes)) return undefined;
  const path: string[] = [];
  let siblings = value;
  for (const index of indexes) {
    if (!Array.isArray(siblings)) return undefined;
    const storedIndex = findFormObjectStorageIndex(siblings, index);
    if (storedIndex === undefined) return undefined;
    if (path.length) path.push("children");
    path.push(String(storedIndex));
    siblings = siblings[storedIndex].children;
  }
  if (fieldName) path.push(fieldName);
  return path.join(".");
}

export function mergeFormTreeDraft(
  current: FormObjectValue,
  next: FormObjectValue,
  idKey = 'id',
): FormObjectValue {
  return {
    ...current,
    ...next,
    [idKey]: getFormTreeNodeId(current, idKey) || getFormTreeNodeId(next, idKey),
    children: Array.isArray(current.children) ? current.children : [],
  };
}

function addressIndexes(address: string) {
  if (!address) return [];
  return address.split('.').map((part) => Number(part) - 1);
}

function validIndexes(indexes: readonly number[]) {
  return indexes.length > 0 && indexes.every((index) => Number.isInteger(index) && index >= 0);
}

export function formTreeNodeAt(nodes: readonly FormObjectValue[], address: string): FormObjectValue | undefined {
  const indexes = addressIndexes(address);
  if (!validIndexes(indexes)) return undefined;
  let level: readonly FormObjectValue[] = nodes;
  let node: FormObjectValue | undefined;
  for (const index of indexes) {
    node = level[index];
    if (!node) return undefined;
    level = getFormTreeChildren(node);
  }
  return node;
}

export function locateFormTreeAddress(
  before: readonly FormObjectValue[],
  address: string,
  after: readonly FormObjectValue[],
  idKey: string,
) {
  const indexes = addressIndexes(address);
  if (!validIndexes(indexes)) return undefined;
  let previous = before;
  let current = after;
  let resolved: string | null = null;
  for (const index of indexes) {
    const moved = locateFormListItem(previous, index, current, idKey);
    const oldNode = previous[index];
    const node = moved === undefined ? undefined : current[moved];
    if (moved === undefined || !oldNode || !node) return undefined;
    resolved = formTreeAddress(resolved, moved);
    previous = getFormTreeChildren(oldNode);
    current = getFormTreeChildren(node);
  }
  return resolved ?? undefined;
}

function mapAt(
  nodes: readonly FormObjectValue[],
  indexes: readonly number[],
  update: (node: FormObjectValue) => FormObjectValue,
): FormObjectValue[] | null {
  const [index, ...rest] = indexes;
  if (index === undefined || index < 0 || index >= nodes.length) return null;
  let missing = false;
  const mapped = nodes.map((node, current) => {
    if (current !== index) return node;
    if (rest.length === 0) return update(node);
    const children = mapAt(getFormTreeChildren(node), rest, update);
    if (!children) {
      missing = true;
      return node;
    }
    return { ...node, children };
  });
  return missing ? null : mapped;
}

function removeAt(nodes: readonly FormObjectValue[], indexes: readonly number[]): FormObjectValue[] | null {
  const [index, ...rest] = indexes;
  if (index === undefined || index < 0 || index >= nodes.length) return null;
  if (rest.length === 0) return nodes.filter((_, current) => current !== index);
  const node = nodes[index];
  if (!node) return null;
  const children = removeAt(getFormTreeChildren(node), rest);
  if (!children) return null;
  return nodes.map((current, currentIndex) => currentIndex === index ? { ...current, children } : current);
}

function insertBefore(
  nodes: readonly FormObjectValue[],
  indexes: readonly number[],
  nextNode: FormObjectValue,
): FormObjectValue[] | null {
  const [index, ...rest] = indexes;
  if (index === undefined || index < 0) return null;
  if (rest.length === 0) {
    const at = Math.min(index, nodes.length);
    return [...nodes.slice(0, at), nextNode, ...nodes.slice(at)];
  }
  if (index >= nodes.length) return null;
  const node = nodes[index];
  if (!node) return null;
  const children = insertBefore(getFormTreeChildren(node), rest, nextNode);
  if (!children) return null;
  return nodes.map((current, currentIndex) => currentIndex === index ? { ...current, children } : current);
}

function adjustAfterRemoval(active: readonly number[], target: readonly number[]): number[] | null {
  const parentLength = active.length - 1;
  if (parentLength < 0) return null;
  for (let depth = 0; depth < parentLength; depth += 1) {
    if (target[depth] === undefined) return null;
    if (target[depth] !== active[depth]) return [...target];
  }
  if (target.length <= parentLength) return null;
  if (target[parentLength] === active[parentLength]) return null;
  const next = [...target];
  if (target[parentLength]! > active[parentLength]!) next[parentLength] = target[parentLength]! - 1;
  return next;
}

export function insertFormTreeNode(
  nodes: readonly FormObjectValue[],
  parentAddress: string | null,
  nextNode: FormObjectValue,
  idKey = 'id',
): FormObjectValue[] {
  if (parentAddress === null) return numberFormTreeNodes([...nodes, nextNode], idKey);
  const parentIndexes = addressIndexes(parentAddress);
  if (!validIndexes(parentIndexes) || !formTreeNodeAt(nodes, parentAddress)) return [...nodes];
  const inserted = mapAt(nodes, parentIndexes, (node) => ({
    ...node,
    children: [...getFormTreeChildren(node), nextNode],
  }));
  return inserted ? numberFormTreeNodes(inserted, idKey) : [...nodes];
}

export function removeFormTreeNode(
  nodes: readonly FormObjectValue[],
  address: string,
  idKey = 'id',
): FormObjectValue[] {
  const indexes = addressIndexes(address);
  if (!validIndexes(indexes)) return [...nodes];
  const removed = removeAt(nodes, indexes);
  return removed ? numberFormTreeNodes(removed, idKey) : [...nodes];
}

export function moveFormTreeNode(
  nodes: readonly FormObjectValue[],
  activeAddress: string,
  overAddress: string,
  idKey = 'id',
): FormObjectValue[] | null {
  if (activeAddress === overAddress || overAddress.startsWith(`${activeAddress}.`)) return null;
  const activeIndexes = addressIndexes(activeAddress);
  const overIndexes = addressIndexes(overAddress);
  if (!validIndexes(activeIndexes) || !validIndexes(overIndexes)) return null;
  const activeNode = formTreeNodeAt(nodes, activeAddress);
  if (!activeNode) return null;
  const adjusted = adjustAfterRemoval(activeIndexes, overIndexes);
  if (!adjusted) return null;
  const removed = removeAt(nodes, activeIndexes);
  if (!removed) return null;
  const inserted = insertBefore(removed, adjusted, activeNode);
  return inserted ? numberFormTreeNodes(inserted, idKey) : null;
}

export function moveFormTreeNodeInto(
  nodes: readonly FormObjectValue[],
  activeAddress: string,
  parentAddress: string,
  idKey = 'id',
): FormObjectValue[] | null {
  if (activeAddress === parentAddress || parentAddress.startsWith(`${activeAddress}.`)) return null;
  const activeIndexes = addressIndexes(activeAddress);
  const parentIndexes = addressIndexes(parentAddress);
  if (!validIndexes(activeIndexes) || !validIndexes(parentIndexes)) return null;
  const activeNode = formTreeNodeAt(nodes, activeAddress);
  if (!activeNode || !formTreeNodeAt(nodes, parentAddress)) return null;
  const adjusted = adjustAfterRemoval(activeIndexes, parentIndexes);
  if (!adjusted) return null;
  const removed = removeAt(nodes, activeIndexes);
  if (!removed) return null;
  const inserted = mapAt(removed, adjusted, (node) => ({
    ...node,
    children: [...getFormTreeChildren(node), activeNode],
  }));
  return inserted ? numberFormTreeNodes(inserted, idKey) : null;
}

export function getFormTreeSubtreeDepth(node: FormObjectValue): number {
  const children = getFormTreeChildren(node);
  return children.length === 0
    ? 1
    : 1 + Math.max(...children.map((child) => getFormTreeSubtreeDepth(child)));
}

export function getFormTreeDepth(nodes: readonly FormObjectValue[], address: string): number | undefined {
  return formTreeNodeAt(nodes, address) ? address.split('.').length : undefined;
}
