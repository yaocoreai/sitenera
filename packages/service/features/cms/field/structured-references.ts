import { cmsValueBehavior, type CmsEmbed, type CmsValueBehavior } from "../value/behavior.ts";
import { cmsResource } from "../value/resources.ts";
import { cmsLinkAssetType } from "../value/resource-ref.ts";
import {
  isCmsEditorDocument,
  isCmsLinkStored,
  isCmsResourceRef,
  parseCmsReference,
  type ParsedCmsReference,
  type ValueTypeNode,
} from "../value/index.ts";

export type FieldValueReference = Readonly<{
  path: string;
  resourceType: string;
  resourceId: string;
  referenceKey?: string;
  linkTarget?: true;
}>;

export function collectValueReferences(schema: ValueTypeNode, value: unknown): readonly FieldValueReference[] {
  const references: FieldValueReference[] = [];
  collectNodeReferences(schema, value, "$", references);
  return references;
}

const referenceWalks = {
  none: () => false,
  object(node: ValueTypeNode, value: unknown, path: string, output: FieldValueReference[]) {
    if (!isRecord(value)) return false;
    for (const field of node.fields ?? []) {
      if (Object.hasOwn(value, field.key) && value[field.key] !== undefined)
        collectNodeReferences(field, value[field.key], `${path}.${field.key}`, output);
    }
    return true;
  },
  array(node: ValueTypeNode, value: unknown, path: string, output: FieldValueReference[]) {
    if (!Array.isArray(value) || !node.items) return false;
    value.forEach((item, index) =>
      collectNodeReferences(node.items!, item, `${path}[${index}]`, output),
    );
    return true;
  },
  tree(node: ValueTypeNode, value: unknown, path: string, output: FieldValueReference[]) {
    if (!Array.isArray(value)) return false;
    collectTreeReferences(node, value, path, output);
    return true;
  },
} satisfies Record<CmsValueBehavior["walk"], (node: ValueTypeNode, value: unknown, path: string, output: FieldValueReference[]) => boolean>;

function collectNodeReferences(
  node: ValueTypeNode,
  value: unknown,
  path: string,
  output: FieldValueReference[],
) {
  const behavior = cmsValueBehavior(node.type);
  if (!behavior) return;
  if (referenceWalks[behavior.walk](node, value, path, output)) return;
  embedReferences[behavior.embed](behavior, value, path, output);
}

const embedReferences = {
  none() {},
  structured() {},
  column(behavior: CmsValueBehavior, value: unknown, path: string, output: FieldValueReference[]) {
    if (!behavior.resource) return;
    const values = behavior.many ? value : [value];
    if (!Array.isArray(values)) return;
    const resource = cmsResource(behavior.resource);
    values.forEach((item, index) => {
      const reference = resource.valueReference(item, behavior.many ? `${path}[${index}]` : path);
      if (reference) output.push(reference);
    });
  },
  inline(behavior: CmsValueBehavior, value: unknown, path: string, output: FieldValueReference[]) {
    const values = behavior.many ? value : [value];
    if (!Array.isArray(values)) return;
    values.forEach((item, index) => {
      if (!isCmsLinkStored(item)) return;
      const parsed = parseCmsReference(item.reference);
      const reference = parsed ? linkTargetReference(parsed, behavior.many ? `${path}[${index}]` : path, item.id) : undefined;
      if (reference) output.push(reference);
    });
  },
  editor(_behavior: CmsValueBehavior, value: unknown, path: string, output: FieldValueReference[]) {
    collectEditorDocumentReferences(value, path, output);
  },
} satisfies Record<CmsEmbed, (behavior: CmsValueBehavior, value: unknown, path: string, output: FieldValueReference[]) => void>;

const linkTargetReferences = {
  asset(parsed: ParsedCmsReference, path: string, id: string): FieldValueReference | undefined {
    if (parsed.kind !== "asset") return undefined;
    return {
      path,
      resourceType: parsed.assetType,
      resourceId: id,
      referenceKey: parsed.reference,
      linkTarget: true,
    };
  },
  module(parsed: ParsedCmsReference, path: string, id: string): FieldValueReference | undefined {
    if (parsed.kind !== "module") return undefined;
    return {
      path,
      resourceType: "module",
      resourceId: id,
      referenceKey: parsed.reference,
      linkTarget: true,
    };
  },
  resource: () => undefined,
} satisfies Record<ParsedCmsReference["kind"], (parsed: ParsedCmsReference, path: string, id: string) => FieldValueReference | undefined>;

function linkTargetReference(parsed: ParsedCmsReference, path: string, id: string) {
  return linkTargetReferences[parsed.kind](parsed, path, id);
}

const editorResourceReferences = {
  module(_parsed: ParsedCmsReference, path: string, id: string, referenceKey: string): FieldValueReference {
    return { path, resourceType: "module", resourceId: id, referenceKey };
  },
  resource(parsed: ParsedCmsReference, path: string, id: string): FieldValueReference | undefined {
    if (parsed.kind !== "resource") return undefined;
    return { path, resourceType: parsed.resource, resourceId: id };
  },
  asset(parsed: ParsedCmsReference, path: string, id: string, referenceKey: string): FieldValueReference | undefined {
    if (parsed.kind !== "asset") return undefined;
    return {
      path,
      resourceType: parsed.assetType,
      resourceId: id,
      referenceKey,
      ...(parsed.assetType === cmsLinkAssetType ? { linkTarget: true as const } : {}),
    };
  },
} satisfies Record<ParsedCmsReference["kind"], (parsed: ParsedCmsReference, path: string, id: string, referenceKey: string) => FieldValueReference | undefined>;

function editorResourceReference(resource: unknown, path: string): FieldValueReference | undefined {
  if (!isCmsResourceRef(resource)) return undefined;
  const parsed = parseCmsReference(resource.reference);
  if (!parsed) return undefined;
  return editorResourceReferences[parsed.kind](parsed, path, resource.id, resource.reference);
}

function collectEditorDocumentReferences(
  value: unknown,
  path: string,
  output: FieldValueReference[],
) {
  if (!isCmsEditorDocument(value)) return;
  for (const reference of value.references) {
    if ("type" in reference && reference.type === "link") {
      const parsed = parseCmsReference(reference.value.reference);
      const target = parsed ? linkTargetReference(parsed, path, reference.value.id) : undefined;
      if (target) output.push(target);
      continue;
    }
    const { key: _key, ...resource } = reference;
    const stored = editorResourceReference(resource, path);
    if (stored) output.push(stored);
  }
}

function collectTreeReferences(
  schema: ValueTypeNode,
  nodes: readonly unknown[],
  path: string,
  output: FieldValueReference[],
) {
  nodes.forEach((node, index) => {
    if (!isRecord(node)) return;
    const nodePath = `${path}[${index}]`;
    for (const field of schema.fields ?? []) {
      if (Object.hasOwn(node, field.key) && node[field.key] !== undefined)
        collectNodeReferences(field, node[field.key], `${nodePath}.${field.key}`, output);
    }
    if (Array.isArray(node.children))
      collectTreeReferences(schema, node.children, `${nodePath}.children`, output);
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

