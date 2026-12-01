import type { Fragment, Node as ProseMirrorNode } from "@tiptap/pm/model";

type TextSerializer = (props: {
  node: ProseMirrorNode;
  pos: number;
  parent: ProseMirrorNode;
  index: number;
  range: { from: number; to: number };
}) => string;

export type TextSerializers = Record<string, TextSerializer>;

type CountStep = {
  jsonID?: string;
  from?: number;
  to?: number;
  gapFrom?: number;
  gapTo?: number;
  slice?: { content: Fragment };
  apply: (doc: ProseMirrorNode) => { doc: ProseMirrorNode | null };
};

export type CountTransaction = {
  docChanged: boolean;
  doc: ProseMirrorNode;
  before: ProseMirrorNode;
  steps: readonly CountStep[];
};

export function plainTextCount(doc: ProseMirrorNode, serializers: TextSerializers) {
  const range = { from: 0, to: doc.content.size };
  let count = 0;
  doc.nodesBetween(range.from, range.to, (node, pos, parent, index) => {
    const serialize = serializers[node.type.name];
    if (serialize) {
      if (parent) count += serialize({ node, pos, parent, index, range }).length;
      return false;
    }
    if (node.isText) count += node.text?.length ?? 0;
  });
  return count;
}

export function adjustedTextCount(current: number, transaction: CountTransaction, serializers: TextSerializers) {
  if (!transaction.docChanged) return current;
  if (hasTextSerializer(serializers)) return plainTextCount(transaction.doc, serializers);
  let doc = transaction.before;
  let count = current;
  const steps = transaction.steps;
  for (let index = 0; index < steps.length; index += 1) {
    const step = steps[index]!;
    const delta = textCountDelta(doc, step);
    if (delta === undefined) return plainTextCount(transaction.doc, serializers);
    count += delta;
    if (index === steps.length - 1) break;
    const applied = step.apply(doc).doc;
    if (!applied) return plainTextCount(transaction.doc, serializers);
    doc = applied;
  }
  return count;
}

function hasTextSerializer(serializers: TextSerializers) {
  for (const key in serializers) if (Object.hasOwn(serializers, key)) return true;
  return false;
}

function textCountDelta(doc: ProseMirrorNode, step: CountStep) {
  const id = step.jsonID;
  if (id === "addMark" || id === "removeMark" || id === "addNodeMark" || id === "removeNodeMark" || id === "attr" || id === "docAttr") return 0;
  if (id === "replace" && step.slice && typeof step.from === "number" && typeof step.to === "number") {
    return fragmentTextCount(step.slice.content) - rangeTextCount(doc, step.from, step.to);
  }
  if (id === "replaceAround" && step.slice && typeof step.from === "number" && typeof step.to === "number" && typeof step.gapFrom === "number" && typeof step.gapTo === "number") {
    return fragmentTextCount(step.slice.content) + rangeTextCount(doc, step.gapFrom, step.gapTo) - rangeTextCount(doc, step.from, step.to);
  }
  return undefined;
}

function rangeTextCount(doc: ProseMirrorNode, from: number, to: number) {
  if (from >= to) return 0;
  let count = 0;
  doc.nodesBetween(from, to, (node, pos) => {
    if (!node.isText || !node.text) return;
    const start = Math.max(from, pos);
    const end = Math.min(to, pos + node.nodeSize);
    if (end > start) count += end - start;
  });
  return count;
}

function fragmentTextCount(fragment: Fragment) {
  let count = 0;
  fragment.descendants((node) => {
    if (node.isText) count += node.text?.length ?? 0;
  });
  return count;
}
