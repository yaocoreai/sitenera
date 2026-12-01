import { isRichTextCellBlock, isRichTextCellMedia, isRichTextCellTable, isRichTextInlineNode, isRichTextTableCell } from '@admin/common/editor/rich-text/types';
import type { RichTextInlineNode, RichTextLinkNode, RichTextNode } from '@admin/common/editor/rich-text';
import { markdownReferenceKeys } from '@admin/common/editor/markdown/assets';
import type { TiptapEditorFile } from '@admin/common/editor/tiptap/types';
import { cmsStoredAssetRole } from "../contract/asset-role.ts";
import type { CmsAssetType } from "../contract/asset-type.ts";
import type { CmsResourceName } from "../contract/resource-name.ts";
import {
  formatAssetReference,
  formatModuleReference,
  isCmsAssetRef,
  isCmsModuleRef,
  isCmsResourceRef,
  isCmsStoredAssetType,
  cmsStoredLinkRole,
  parseCmsReference,
  type CmsAssetReference,
  type CmsResourceRef,
  type ParsedCmsReference,
} from "../contract/resource-ref.ts";
import { isCmsLinkStored as isStoredCmsLink, isCmsLinkValue as isStoredCmsLinkValue, type CmsLinkHrefStored, type CmsLinkStored, type CmsLinkValue, type CmsLinkTarget } from "../contract/link.ts";
import {
  emptyCmsHtmlEditorDocument,
  emptyCmsMarkdownEditorDocument,
  emptyCmsRichTextEditorDocument,
  isCmsEditorDocument as editorDocumentStored,
  isCmsEditorReference as editorReferenceStored,
  isCmsHtmlEditorDocument,
  isCmsMarkdownEditorDocument,
  isCmsRichTextEditorDocument,
} from "../contract/editor-document.ts";
export {
  formatAssetReference,
  formatModuleReference,
  isCmsAssetRef,
  isCmsModuleRef,
  isCmsResourceRef,
  isCmsStoredAssetType,
  cmsStoredLinkRole,
  parseCmsReference,
};
export type { CmsAssetReference, CmsAssetType, CmsResourceRef, ParsedCmsReference, CmsLinkHrefStored, CmsLinkValue };

const editorAssetSelections = {
  file: 'file',
  image: 'image',
  audio: 'media',
  video: 'media',
} as const satisfies Record<CmsAssetType, 'file' | 'image' | 'media'>;

export function editorAssetSelection(type: CmsAssetType, asset: { title: string; alt?: string }) {
  return {
    name: cmsStoredAssetRole(type, "imageAlt") ? asset.alt || asset.title : asset.title,
    type: editorAssetSelections[type],
  };
}

const editorFileAssetTypes = {
  file: "file",
  image: "image",
  media: "video",
  audio: "audio",
} as const satisfies Record<TiptapEditorFile["type"], CmsAssetType>;

export function editorFileAssetType(type: string): CmsAssetType {
  return Object.hasOwn(editorFileAssetTypes, type) ? editorFileAssetTypes[type as TiptapEditorFile["type"]] : "file";
}


export type CmsEditorLink = CmsLinkStored;
export type CmsEditorLinkValue = CmsLinkValue;

const storedLinkLabels = {
  asset: () => "Link",
  module: (parsed: ParsedCmsReference) => parsed.kind === "module" ? parsed.moduleKey : "",
  resource: (_parsed: ParsedCmsReference, reference: string) => reference,
} satisfies Record<ParsedCmsReference["kind"], (parsed: ParsedCmsReference, reference: string) => string>;

export function cmsEditorLinkLabel(link: CmsEditorLink) {
  const parsed = parseCmsReference(link.reference);
  return parsed ? storedLinkLabels[parsed.kind](parsed, link.reference) : link.reference;
}

export function joinCmsAddress(parts: readonly (string | undefined)[], title?: string) {
  const seen = new Set<string>();
  const heading = title?.trim();
  if (heading) seen.add(heading);
  const next: string[] = [];
  for (const part of parts) {
    const value = part?.trim();
    if (!value || seen.has(value)) continue;
    seen.add(value);
    next.push(value);
  }
  return next.join(' · ');
}

function cmsResolvedLinkParts(resolved?: {
  title?: string;
  label?: string;
  href?: string;
}) {
  const title = resolved?.title?.trim() || resolved?.label?.trim();
  const href = resolved?.href?.trim();
  return [title, href].filter((part): part is string => Boolean(part));
}

export function cmsResolvedLinkText(resolved?: {
  title?: string;
  label?: string;
  href?: string;
}) {
  return joinCmsAddress(cmsResolvedLinkParts(resolved));
}

export function cmsEntryLinkParts(
  link: CmsEditorLinkValue | undefined,
  links: ReadonlyMap<string, { title?: string; href?: string }>,
  entries: ReadonlyMap<string, { label?: string; href?: string }>,
) {
  if (!link) return [];
  if ("href" in link) return [link.href];
  const parsed = parseCmsReference(link.reference);
  return parsed ? storedLinkPartReaders[parsed.kind](link, links, entries) : [link.id];
}

const storedLinkPartReaders = {
  asset(link: { id: string }, links: ReadonlyMap<string, { title?: string; href?: string }>): string[] {
    const resolved = links.get(link.id);
    if (!resolved) return [];
    const parts = cmsResolvedLinkParts(resolved);
    return parts.length ? parts : [link.id];
  },
  module(link: { reference: string; id: string }, _links: ReadonlyMap<string, { title?: string; href?: string }>, entries: ReadonlyMap<string, { label?: string; href?: string }>): string[] {
    const moduleKey = moduleKeyFromReference(link.reference);
    if (!moduleKey) return [link.id];
    const entry = entries.get(`${moduleKey}:${link.id}`);
    if (!entry) return [];
    const parts = cmsResolvedLinkParts(entry);
    return parts.length ? parts : [`${moduleKey} · ${link.id}`];
  },
  resource: (link: { id: string }) => [link.id],
} satisfies Record<ParsedCmsReference["kind"], (
  link: { reference: string; id: string },
  links: ReadonlyMap<string, { title?: string; href?: string }>,
  entries: ReadonlyMap<string, { label?: string; href?: string }>,
) => string[]>;

export function cmsEntryLinkLine(
  link: CmsEditorLinkValue | undefined,
  links: ReadonlyMap<string, { title?: string; href?: string }>,
  entries: ReadonlyMap<string, { label?: string; href?: string }>,
) {
  return joinCmsAddress(cmsEntryLinkParts(link, links, entries));
}

export type CmsEditorResourceReference = Readonly<{ key: string } & CmsResourceRef>;
export type CmsEditorLinkReference = Readonly<{ key: string; type: 'link'; value: CmsEditorLink }>;
export type CmsEditorReference = CmsEditorResourceReference | CmsEditorLinkReference;

export function sameEditorReferences(left: readonly CmsEditorReference[], right: readonly CmsEditorReference[]) {
  return left === right || (left.length === right.length && left.every((item, index) => item === right[index]));
}
export type CmsEditorDocument<T> = { content: T; references: CmsEditorReference[] };
export type CmsResolvedEditorResource = {
  kind: 'cmsAsset';
  id: string;
  type: CmsAssetType;
  url: string;
  name: string;
  alt?: string;
  provider?: string;
  contentType?: string;
  resourceId?: string;
  posterExtensionId?: string;
  poster?: { url?: string };
  remark?: string;
};

export const emptyHtmlDocument = (): CmsEditorDocument<string> => emptyCmsHtmlEditorDocument();
export const emptyMarkdownDocument = (): CmsEditorDocument<string> & { kind: "markdown" } => emptyCmsMarkdownEditorDocument();
export const emptyRichTextDocument = (): CmsEditorDocument<RichTextNode[]> => emptyCmsRichTextEditorDocument();

export function isCmsLinkStored(value: unknown): value is CmsEditorLink {
  return isStoredCmsLink(value);
}

export function coerceCmsEditorLink(value: unknown): CmsEditorLink | null {
  return isCmsLinkStored(value) ? value : null;
}

export function isCmsEditorLinkValue(value: unknown): value is CmsEditorLinkValue {
  return isStoredCmsLinkValue(value);
}

export function coerceCmsEditorLinkValue(value: unknown): CmsEditorLinkValue | null {
  return isCmsEditorLinkValue(value) ? value : null;
}

export type CmsLinkSettingValue = CmsEditorLinkValue | string;

export function readCmsLinkSettingValue(value: unknown): CmsLinkSettingValue | null {
  if (typeof value === "string") return value.trim() || null;
  return coerceCmsEditorLinkValue(value);
}

export function readCmsLinkSettingValues(values: readonly unknown[]): CmsLinkSettingValue[] {
  return values.map(readCmsLinkSettingValue).filter((value) => value !== null);
}

export function isCmsEditorDocument(value: unknown): value is CmsEditorDocument<unknown> {
  return editorDocumentStored(value);
}

const settledEditorDocuments = new WeakSet<object>();
const referenceFreeEditorDocuments = new WeakSet<object>();
const knownRichTextReferenceKeys = new WeakMap<object, ReadonlySet<string>>();
const knownRichTextContent = new WeakMap<object, boolean>();
const knownHtmlReferenceKeys = new WeakMap<object, ReadonlySet<string>>();
const knownMarkdownReferenceKeys = new WeakMap<object, ReadonlySet<string>>();
const emptyReferenceKeys: ReadonlySet<string> = new Set();

class StoredEditorDocument {
  constructor(source: object) {
    Object.assign(this, source);
  }
}

function settleEditorDocument<T extends object>(document: T): T {
  if (settledEditorDocuments.has(document)) return document;
  if (document.constructor !== Object) {
    settledEditorDocuments.add(document);
    return document;
  }
  const stored = new StoredEditorDocument(document);
  const htmlKeys = knownHtmlReferenceKeys.get(document);
  if (htmlKeys) knownHtmlReferenceKeys.set(stored, htmlKeys);
  const markdownKeys = knownMarkdownReferenceKeys.get(document);
  if (markdownKeys) knownMarkdownReferenceKeys.set(stored, markdownKeys);
  settledEditorDocuments.add(stored);
  return stored as T;
}

export function isSettledEditorDocument(value: unknown): boolean {
  return typeof value === "object" && value !== null && settledEditorDocuments.has(value);
}

export function isReferenceFreeEditorDocument(value: unknown): boolean {
  return typeof value === "object" && value !== null && referenceFreeEditorDocuments.has(value);
}

export function preparedRichTextReferenceKeys(value: unknown): ReadonlySet<string> | undefined {
  return knownReferenceKeys(knownRichTextReferenceKeys, value);
}

export function preparedRichTextHasContent(value: unknown): boolean | undefined {
  if (!value || typeof value !== "object") return undefined;
  return knownRichTextContent.get(value);
}

export function preparedHtmlReferenceKeys(value: unknown): ReadonlySet<string> | undefined {
  return knownReferenceKeys(knownHtmlReferenceKeys, value);
}

export function preparedMarkdownReferenceKeys(value: unknown): ReadonlySet<string> | undefined {
  return knownReferenceKeys(knownMarkdownReferenceKeys, value);
}

function knownReferenceKeys(cache: WeakMap<object, ReadonlySet<string>>, value: unknown): ReadonlySet<string> | undefined {
  if (!value || typeof value !== "object") return undefined;
  return cache.get(value);
}

export function isHtmlEditorDocument(value: unknown): value is CmsEditorDocument<string> {
  return isCmsHtmlEditorDocument(value);
}

export function isMarkdownEditorDocument(value: unknown): value is CmsEditorDocument<string> & { kind: "markdown" } {
  return isCmsMarkdownEditorDocument(value);
}

export function isRichTextEditorDocument(value: unknown): value is CmsEditorDocument<RichTextNode[]> {
  return isCmsRichTextEditorDocument(value);
}

export function isCmsEditorReference(value: unknown): value is CmsEditorReference {
  return editorReferenceStored(value);
}

export function normalizeHtmlDocument(value: unknown): CmsEditorDocument<string> {
  if (!isCmsHtmlEditorDocument(value)) return emptyHtmlDocument();
  return { content: (value as { content: string }).content, references: (value as { references: CmsEditorDocument<string>["references"] }).references };
}

export function normalizeMarkdownDocument(value: unknown): CmsEditorDocument<string> & { kind: "markdown" } {
  if (!isCmsMarkdownEditorDocument(value)) return emptyMarkdownDocument();
  return { kind: "markdown", content: value.content, references: value.references as CmsEditorDocument<string>["references"] };
}

export function pruneMarkdownDocument(document: CmsEditorDocument<string> & { kind: "markdown" }) {
  if (document.references.length === 0) return document;
  const used = markdownReferenceKeys(document.content);
  const references = document.references.filter((reference) => used.has(reference.key));
  const next = references.length === document.references.length ? document : { ...document, references };
  knownMarkdownReferenceKeys.set(next, used);
  return next;
}

export function sanitizeMarkdownDocument(document: CmsEditorDocument<string> & { kind: "markdown" }) {
  if (isSettledEditorDocument(document)) return document;
  return settleEditorDocument(pruneMarkdownDocument(document));
}

const markdownPreviewKinds = ["image", "video", "audio", "file"] as const;
type MarkdownPreviewKind = (typeof markdownPreviewKinds)[number];

export function markdownPreviewKind(reference: { key: string; reference: string }, resourceType: string | undefined): MarkdownPreviewKind | undefined {
  const kind = reference.key.split("-")[0];
  if (!markdownPreviewKinds.includes(kind as MarkdownPreviewKind)) return undefined;
  const previewKind = kind as MarkdownPreviewKind;
  if (!resourceType || reference.reference !== `asset.${previewKind}` || !markdownPreviewAccepts(previewKind, resourceType)) return undefined;
  return previewKind;
}

function markdownPreviewAccepts(kind: MarkdownPreviewKind, resourceType: string) {
  if (kind === "file") return resourceType === "file" || resourceType === "image" || resourceType === "audio" || resourceType === "video";
  return resourceType === kind;
}

export function normalizeRichTextDocument(value: unknown): CmsEditorDocument<RichTextNode[]> {
  if (!isCmsEditorDocument(value) || !Array.isArray(value.content)) return emptyRichTextDocument();
  return { content: value.content as RichTextNode[], references: value.references };
}

const richPlainTextKeys = ["text", "content", "children", "rows", "cells"] as const;

/** List/search excerpt from an editor document: node `text` leaves only. */
export function extractRichTextPlainText(value: unknown): string {
  if (!isCmsEditorDocument(value) || !Array.isArray(value.content)) return "";
  return extractRichPlainText(value.content).replace(/\s+/g, " ").trim();
}

function extractRichPlainText(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(extractRichPlainText).filter(Boolean).join(" ");
  if (!value || typeof value !== "object") return "";
  const record = value as Record<string, unknown>;
  return richPlainTextKeys
    .flatMap((key) => (record[key] == null ? [] : [extractRichPlainText(record[key])]))
    .filter(Boolean)
    .join(" ");
}

const htmlReferenceKeyPattern = /\bdata-cms-ref=(?:"([A-Za-z0-9_-]+)"|'([A-Za-z0-9_-]+)')/g;
const htmlReferenceTagPattern = /<([A-Za-z][A-Za-z0-9-]*)([^>]*\sdata-cms-ref=(?:"[A-Za-z0-9_-]+"|'[A-Za-z0-9_-]+')[^>]*)>|\bdata-cms-ref=(?:"([A-Za-z0-9_-]+)"|'([A-Za-z0-9_-]+)')/g;
const resolvedHtmlAttributePattern = /\s(?:src|href|aria-label|alt)=(?:"[^"]*"|'[^']*')/gi;

export function pruneHtmlDocument(document: CmsEditorDocument<string>, usedKeys?: ReadonlySet<string>) {
  if (usedKeys?.size === 0 || (!usedKeys && !document.content.includes("data-cms-ref"))) {
    const next = document.references.length === 0 ? document : { ...document, references: [] };
    knownHtmlReferenceKeys.set(next, emptyReferenceKeys);
    return next;
  }
  const used = usedKeys ?? htmlReferenceKeys(document.content);
  const references = document.references.filter((reference) => used.has(reference.key));
  const next = references.length === document.references.length ? document : { ...document, references };
  knownHtmlReferenceKeys.set(next, used);
  return next;
}

function htmlReferenceKeys(content: string) {
  const used = new Set<string>();
  collectHtmlReferenceKeys(content, used);
  return used;
}

function collectHtmlReferenceKeys(content: string, used: Set<string>) {
  htmlReferenceKeyPattern.lastIndex = 0;
  for (const match of content.matchAll(htmlReferenceKeyPattern)) used.add(match[1] ?? match[2]!);
}

export function sanitizeHtmlDocument(document: CmsEditorDocument<string>) {
  if (isSettledEditorDocument(document)) return document;
  if (!document.content.includes("data-cms-ref")) return settleEditorDocument(pruneHtmlDocument(document, emptyReferenceKeys));
  const used = new Set<string>();
  htmlReferenceTagPattern.lastIndex = 0;
  const content = document.content.replace(htmlReferenceTagPattern, (source, tag?: string, attributes?: string, bareDouble?: string, bareSingle?: string) => {
    if (!tag || attributes === undefined) {
      const key = bareDouble ?? bareSingle;
      if (key) used.add(key);
      return source;
    }
    collectHtmlReferenceKeys(attributes, used);
    resolvedHtmlAttributePattern.lastIndex = 0;
    return `<${tag}${attributes.replace(resolvedHtmlAttributePattern, "")}>`;
  });
  return settleEditorDocument(pruneHtmlDocument({ ...document, content }, used));
}

export function usedRichTextReferenceKeys(nodes: readonly RichTextNode[]) {
  const used = new Set<string>();
  const visit = (blocks: readonly RichTextNode[]) =>
    blocks.forEach((node) => {
      if (typeof node.props?.referenceKey === 'string') used.add(node.props.referenceKey);
      for (const inline of richInlines(node.content)) {
        if (inline.type === 'link' && typeof inline.referenceKey === 'string') used.add(inline.referenceKey);
      }
      for (const media of richCellMedia(node.content)) visit([media]);
      for (const nested of richCellStructures(node.content)) visit([nested]);
      if (node.children) visit(node.children);
    });
  visit(nodes);
  return used;
}

export function pruneRichTextDocument(document: CmsEditorDocument<RichTextNode[]>) {
  if (document.references.length === 0) return document;
  const used = usedRichTextReferenceKeys(document.content);
  return { ...document, references: document.references.filter((reference) => used.has(reference.key)) };
}

export function sanitizeRichTextDocument(document: CmsEditorDocument<RichTextNode[]>) {
  if (isSettledEditorDocument(document)) return document;
  const content = stripResolvedRichText(document.content);
  const next = content === document.content ? document : { ...document, content };
  return settleEditorDocument(next.references.length === 0 ? next : pruneRichTextDocument(next));
}

const resolvedRichPropKeys = new Set(["url", "name", "provider", "label", "assetAlt", "assetWidth", "assetHeight"]);

type ReferenceSeen = { reference: boolean; content: boolean; keys?: Set<string> };

export function prepareRichTextDocument(
  document: CmsEditorDocument<readonly RichTextNode[]>,
  storeUrl: (url: string) => string,
) {
  const seen: ReferenceSeen = { reference: false, content: false };
  if (document.references.length > 0) seen.keys = new Set();
  const content = prepareRichTextNodes(document.content, storeUrl, seen);
  const next = content === document.content ? document : { ...document, content };
  const used = seen.keys;
  const settled = settleEditorDocument(used ? pruneKnownRichTextReferences(next, used) : next);
  if (used) knownRichTextReferenceKeys.set(settled, used);
  knownRichTextContent.set(settled, seen.content);
  if (!seen.reference && settled.references.length === 0) referenceFreeEditorDocuments.add(settled);
  return settled;
}

function pruneKnownRichTextReferences<T extends CmsEditorDocument<readonly RichTextNode[]>>(document: T, used: ReadonlySet<string>): T {
  const references = document.references.filter((reference) => used.has(reference.key));
  return references.length === document.references.length ? document : { ...document, references };
}

function prepareRichTextNodes(nodes: readonly RichTextNode[], storeUrl: (url: string) => string, seen: ReferenceSeen): RichTextNode[] {
  let next: RichTextNode[] | undefined;
  for (let index = 0; index < nodes.length; index += 1) {
    const current = nodes[index]!;
    const mapped = prepareRichNode(current, storeUrl, seen);
    if (next) next.push(mapped);
    else if (mapped !== current) next = [...nodes.slice(0, index), mapped];
  }
  return next ?? (nodes as RichTextNode[]);
}

type PreparedRichNode = { node: RichTextNode; content: boolean; reference: boolean; keys: readonly string[] };

const preparedRichNodes = new WeakMap<(url: string) => string, WeakMap<RichTextNode, PreparedRichNode>>();
const noPreparedKeys: readonly string[] = [];

function prepareRichNode(node: RichTextNode, storeUrl: (url: string) => string, seen: ReferenceSeen): RichTextNode {
  const cached = preparedRichNodes.get(storeUrl)?.get(node);
  if (cached) {
    if (cached.content) seen.content = true;
    if (cached.reference) seen.reference = true;
    if (seen.keys) for (const key of cached.keys) seen.keys.add(key);
    return cached.node;
  }
  const local: ReferenceSeen = { reference: false, content: false };
  const content = mapRichInlines(node.content, (inline) => prepareRichInline(inline, storeUrl, local), (child) => prepareRichNode(child, storeUrl, local));
  const children = node.children ? prepareRichTextNodes(node.children, storeUrl, local) : undefined;
  const props = node.props;
  const referenceKey = props && typeof props.referenceKey === "string" ? props.referenceKey : undefined;
  if (referenceKey) noteReference(local, referenceKey);
  const nextProps = !props ? props : referenceKey ? withoutResolvedRichProps(props) : storeRichAddressProps(props, storeUrl);
  const next = content === node.content && children === node.children && nextProps === props ? node : {
    ...node,
    ...(nextProps ? { props: nextProps } : {}),
    ...(content !== undefined ? { content } : {}),
    ...(children ? { children } : {}),
  };
  noteRichTextContent(next, local);
  if (local.content) seen.content = true;
  if (local.reference) seen.reference = true;
  const keys = local.keys && local.keys.size > 0 ? [...local.keys] : noPreparedKeys;
  if (seen.keys) for (const key of keys) seen.keys.add(key);
  let cache = preparedRichNodes.get(storeUrl);
  if (!cache) {
    cache = new WeakMap();
    preparedRichNodes.set(storeUrl, cache);
  }
  cache.set(node, { node: next, content: local.content, reference: local.reference, keys });
  return next;
}

function noteRichTextContent(node: RichTextNode, seen: ReferenceSeen) {
  if (seen.content) return;
  if (typeof node.props?.referenceKey === "string") {
    seen.content = true;
    return;
  }
  if (Array.isArray(node.content)) {
    for (let index = 0; index < node.content.length; index += 1) {
      const inline = node.content[index]!;
      if (inline.type === "text" ? Boolean(inline.text?.trim()) : typeof inline.referenceKey === "string") {
        seen.content = true;
        return;
      }
    }
  }
  if (node.type === "horizontalRule" || node.type === "table") seen.content = true;
}

function noteReference(seen: ReferenceSeen, key: string) {
  seen.reference = true;
  const keys = seen.keys ?? new Set<string>();
  if (!seen.keys) seen.keys = keys;
  keys.add(key);
}

function prepareRichInline(inline: RichTextInlineNode, storeUrl: (url: string) => string, seen: ReferenceSeen): RichTextInlineNode {
  if (inline.type === "text") {
    if (!seen.content && inline.text?.trim()) seen.content = true;
    return inline;
  }
  if (inline.type !== "link") return inline;
  if (typeof inline.referenceKey === "string") {
    noteReference(seen, inline.referenceKey);
    seen.content = true;
    return storedReferenceLink(inline);
  }
  if (!inline.href) return inline;
  const href = storedAddress(storeUrl, inline.href);
  return href === inline.href ? inline : { ...inline, href };
}

function withoutResolvedRichProps(props: Record<string, unknown>) {
  let next: Record<string, unknown> | undefined;
  for (const key in props) {
    if (!Object.hasOwn(props, key) || !resolvedRichPropKeys.has(key)) continue;
    next ??= { ...props };
    delete next[key];
  }
  return next ?? props;
}

const storedAddressCaches = new WeakMap<(url: string) => string, Map<string, string>>();
const storedAddressCacheLimit = 32;

function storedAddress(storeUrl: (url: string) => string, url: string) {
  let cache = storedAddressCaches.get(storeUrl);
  if (!cache) {
    cache = new Map();
    storedAddressCaches.set(storeUrl, cache);
  }
  const cached = cache.get(url);
  if (cached !== undefined) {
    cache.delete(url);
    cache.set(url, cached);
    return cached;
  }
  const stored = storeUrl(url);
  cache.set(url, stored);
  if (cache.size > storedAddressCacheLimit) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  return stored;
}

function storeRichAddressProps(props: Record<string, unknown>, storeUrl: (url: string) => string) {
  let next: Record<string, unknown> | undefined;
  for (const key in props) {
    if (!Object.hasOwn(props, key)) continue;
    const value = props[key];
    const stored = (key === "url" || key === "href" || key === "src") && typeof value === "string" ? storedAddress(storeUrl, value) : value;
    if (stored === value) continue;
    next ??= { ...props };
    next[key] = stored;
  }
  return next ?? props;
}

function stripResolvedRichText(nodes: readonly RichTextNode[]): RichTextNode[] {
  return reuseMapped(nodes, stripResolvedRichNode);
}

function stripResolvedLink(inline: RichTextInlineNode): RichTextInlineNode {
  if (inline.type !== 'link' || typeof inline.referenceKey !== 'string') return inline;
  return storedReferenceLink(inline);
}

function storedReferenceLink(inline: RichTextLinkNode): RichTextInlineNode {
  const referenceKey = inline.referenceKey;
  if (referenceKey === undefined) return inline;
  if (inline.href === undefined && inline.target === undefined && !extraReferenceLinkField(inline)) return inline;
  return { type: 'link', referenceKey, content: inline.content };
}

function extraReferenceLinkField(inline: RichTextLinkNode) {
  for (const key in inline) {
    if (!Object.hasOwn(inline, key)) continue;
    if (key !== "type" && key !== "referenceKey" && key !== "content" && key !== "href" && key !== "target") return true;
  }
  return false;
}

function stripResolvedRichNode(node: RichTextNode): RichTextNode {
  const content = mapRichInlines(node.content, stripResolvedLink, stripResolvedRichNode);
  const children = node.children ? stripResolvedRichText(node.children) : undefined;
  const props = node.props ?? {};
  if (typeof props.referenceKey !== 'string' && content === node.content && children === node.children) return node;
  const next = {
    ...node,
    ...(content !== undefined ? { content } : {}),
    ...(children ? { children } : {}),
  };
  if (typeof props.referenceKey !== 'string') return next;
  const {
    url: _url,
    name: _name,
    provider: _provider,
    label: _label,
    assetAlt: _assetAlt,
    assetWidth: _assetWidth,
    assetHeight: _assetHeight,
    ...stable
  } = props;
  void _url;
  void _name;
  void _provider;
  void _label;
  void _assetAlt;
  void _assetWidth;
  void _assetHeight;
  return { ...next, props: stable };
}

function richInlines(content: RichTextNode['content']): RichTextInlineNode[] {
  if (Array.isArray(content)) return content.filter(isRichTextInlineNode);
  if (!content || !Array.isArray(content.rows)) return [];
  return content.rows.flatMap((row) => {
    if (!row || typeof row !== 'object' || !Array.isArray((row as { cells?: unknown }).cells)) return [];
    return (row as { cells: unknown[] }).cells.filter(isRichTextTableCell).flatMap((cell) => cell.content.filter(isRichTextInlineNode));
  });
}

function richCellMedia(content: RichTextNode['content']): RichTextNode[] {
  return richCellItems(content, isRichTextCellMedia);
}

function richCellStructures(content: RichTextNode['content']): RichTextNode[] {
  return richCellItems(content, (value): value is RichTextNode => isRichTextCellTable(value) || isRichTextCellBlock(value));
}

function richCellItems(content: RichTextNode['content'], include: (value: unknown) => value is RichTextNode): RichTextNode[] {
  if (!content || Array.isArray(content) || !Array.isArray(content.rows)) return [];
  return content.rows.flatMap((row) => {
    if (!row || typeof row !== 'object' || !Array.isArray((row as { cells?: unknown }).cells)) return [];
    return (row as { cells: unknown[] }).cells.filter(isRichTextTableCell).flatMap((cell) => cell.content.filter(include));
  });
}

export function mapRichInlines(
  content: RichTextNode['content'],
  mapInline: (inline: RichTextInlineNode) => RichTextInlineNode,
  mapMedia: (node: RichTextNode) => RichTextNode = (node) => node,
): RichTextNode['content'] {
  if (Array.isArray(content)) return reuseMapped(content, (item) => isRichTextInlineNode(item) ? mapInline(item) : item);
  if (!content || !Array.isArray(content.rows)) return content;
  let rows: typeof content.rows | undefined;
  for (let index = 0; index < content.rows.length; index += 1) {
    const row = content.rows[index];
    const mapped = mapRichTableRow(row, mapInline, mapMedia);
    if (rows) rows.push(mapped);
    else if (mapped !== row) rows = [...content.rows.slice(0, index), mapped];
  }
  return rows ? { ...content, rows } : content;
}

function mapRichTableRow(
  row: unknown,
  mapInline: (inline: RichTextInlineNode) => RichTextInlineNode,
  mapMedia: (node: RichTextNode) => RichTextNode,
) {
  if (!row || typeof row !== 'object' || !Array.isArray((row as { cells?: unknown }).cells)) return row;
  const record = row as { cells: unknown[] };
  let cells: unknown[] | undefined;
  for (let index = 0; index < record.cells.length; index += 1) {
    const cell = record.cells[index];
    if (!isRichTextTableCell(cell)) {
      cells ??= record.cells.slice(0, index).filter(isRichTextTableCell);
      continue;
    }
    const cellContent = reuseMapped(cell.content, (item) => {
      if (isRichTextCellMedia(item) || isRichTextCellTable(item) || isRichTextCellBlock(item)) return mapMedia(item);
      return isRichTextInlineNode(item) ? mapInline(item) : item;
    });
    if (cellContent === cell.content) {
      if (cells) cells.push(cell);
      continue;
    }
    cells ??= record.cells.slice(0, index);
    cells.push({ ...cell, content: cellContent });
  }
  return cells ? { ...record, cells } : row;
}

function reuseMapped<T>(items: readonly T[], map: (item: T) => T): T[] {
  let next: T[] | undefined;
  for (let index = 0; index < items.length; index += 1) {
    const current = items[index] as T;
    const mapped = map(current);
    if (next) next.push(mapped);
    else if (mapped !== current) next = [...items.slice(0, index), mapped];
  }
  return next ?? (items as T[]);
}

export function createReferenceKey(type: string) {
  return `${type}-${crypto.randomUUID()}`;
}

export function isCmsEditorLinkReference(
  reference: CmsEditorReference,
): reference is CmsEditorLinkReference {
  return "type" in reference && reference.type === "link";
}

export function isCmsEditorResourceReference(
  reference: CmsEditorReference,
): reference is CmsEditorResourceReference {
  return !isCmsEditorLinkReference(reference);
}

type EditorResourceRole = {
  asset: { role: "asset"; id: string };
  module: { role: "module"; moduleKey: string; id: string };
};
type EditorResourceRolesCover = [keyof EditorResourceRole] extends [CmsResourceName]
  ? [CmsResourceName] extends [keyof EditorResourceRole] ? true : never
  : never;
const editorResourceRolesCover: EditorResourceRolesCover = true;
void editorResourceRolesCover;

export type EditorReferenceClass =
  | EditorResourceRole[CmsResourceName]
  | { role: "link-asset"; id: string; target: CmsLinkTarget }
  | { role: "link-module"; moduleKey: string; id: string; target: CmsLinkTarget }
  | { role: "none" };

const resourceClasses = {
  asset: (reference: CmsEditorResourceReference): EditorReferenceClass => ({ role: "asset", id: reference.id }),
  resource: (): EditorReferenceClass => ({ role: "none" }),
  module: (reference: CmsEditorResourceReference, parsed: ParsedCmsReference): EditorReferenceClass =>
    parsed.kind === "module" ? { role: "module", moduleKey: parsed.moduleKey, id: reference.id } : { role: "none" },
} satisfies Record<ParsedCmsReference["kind"], (reference: CmsEditorResourceReference, parsed: ParsedCmsReference) => EditorReferenceClass>;

const linkClasses = {
  asset: (link: CmsEditorLink): EditorReferenceClass => ({ role: "link-asset", id: link.id, target: link.target }),
  module: (link: CmsEditorLink, parsed: ParsedCmsReference): EditorReferenceClass =>
    parsed.kind === "module" ? { role: "link-module", moduleKey: parsed.moduleKey, id: link.id, target: link.target } : { role: "none" },
  resource: (): EditorReferenceClass => ({ role: "none" }),
} satisfies Record<ParsedCmsReference["kind"], (link: CmsEditorLink, parsed: ParsedCmsReference) => EditorReferenceClass>;

export function classifyEditorReference(reference: CmsEditorReference): EditorReferenceClass {
  if (isCmsEditorLinkReference(reference)) {
    const parsed = parseCmsReference(reference.value.reference);
    return parsed ? linkClasses[parsed.kind](reference.value, parsed) : { role: "none" };
  }
  const parsed = parseCmsReference(reference.reference);
  return parsed ? resourceClasses[parsed.kind](reference, parsed) : { role: "none" };
}

export type EditorReferenceIds = {
  assetIds: string[];
  moduleRefs: { reference: string; id: string }[];
  linkIds: string[];
};

const editorIdBuckets = {
  asset: "assetIds",
  module: "moduleRefs",
} as const satisfies Record<CmsResourceName, keyof EditorReferenceIds | "none">;

const referenceIdWriters = {
  asset: (item: EditorReferenceClass, out: EditorReferenceIds) => {
    if (item.role === "asset") out[editorIdBuckets.asset].push(item.id);
  },
  module: (item: EditorReferenceClass, out: EditorReferenceIds) => {
    if (item.role === "module") out[editorIdBuckets.module].push({ reference: item.moduleKey, id: item.id });
  },
  "link-asset": (item: EditorReferenceClass, out: EditorReferenceIds) => {
    if (item.role === "link-asset") out.linkIds.push(item.id);
  },
  "link-module": (item: EditorReferenceClass, out: EditorReferenceIds) => {
    if (item.role === "link-module") out.moduleRefs.push({ reference: item.moduleKey, id: item.id });
  },
  none: () => undefined,
} satisfies Record<EditorReferenceClass["role"], (item: EditorReferenceClass, out: EditorReferenceIds) => void>;

export function collectEditorReferenceIds(references: readonly CmsEditorReference[]): EditorReferenceIds {
  const out: EditorReferenceIds = { assetIds: [], moduleRefs: [], linkIds: [] };
  for (const reference of references) {
    const item = classifyEditorReference(reference);
    referenceIdWriters[item.role](item, out);
  }
  return out;
}

export type EditorReferenceSources = {
  assets: ReadonlyMap<string, { url: string; name: string; alt?: string; provider?: string }>;
  moduleEntries: ReadonlyMap<string, { reference?: string; id?: string; href?: string; label?: string }>;
  links: ReadonlyMap<string, { title?: string; href?: string }>;
};

export type EditorReferenceFace = {
  role: EditorReferenceClass["role"];
  asset?: { url: string; name: string; alt?: string; provider?: string };
  href?: string;
  label?: string;
  blank: boolean;
  moduleEntry?: { href?: string; label?: string };
};

export type EditorReferenceProjection = EditorReferenceSources & {
  hasAssetLinks: boolean;
  hasModuleLinks: boolean;
};

export function editorReferenceLinkAddress(face: EditorReferenceFace, sources: EditorReferenceProjection) {
  if (face.href) return face.href;
  if (face.role === "link-asset" && sources.hasAssetLinks) return "";
  if (face.role === "link-module" && sources.hasModuleLinks) return "";
  return undefined;
}

const referenceFaces = {
  asset(item: EditorReferenceClass, sources: EditorReferenceSources): EditorReferenceFace {
    if (item.role !== "asset") return { role: "none", blank: false };
    const asset = sources.assets.get(item.id);
    return asset ? { role: "asset", blank: false, asset } : { role: "asset", blank: false };
  },
  module(item: EditorReferenceClass, sources: EditorReferenceSources): EditorReferenceFace {
    if (item.role !== "module") return { role: "none", blank: false };
    const entry = sources.moduleEntries.get(`${item.moduleKey}:${item.id}`);
    return {
      role: "module",
      blank: false,
      href: entry?.href,
      label: entry ? entry.label || `${entry.reference ?? item.moduleKey} · ${entry.id ?? item.id}` : undefined,
      ...(entry ? { moduleEntry: entry } : {}),
    };
  },
  "link-asset"(item: EditorReferenceClass, sources: EditorReferenceSources): EditorReferenceFace {
    if (item.role !== "link-asset") return { role: "none", blank: false };
    const link = sources.links.get(item.id);
    return { role: "link-asset", blank: item.target === "_blank", href: link?.href, label: link?.title || item.id };
  },
  "link-module"(item: EditorReferenceClass, sources: EditorReferenceSources): EditorReferenceFace {
    if (item.role !== "link-module") return { role: "none", blank: false };
    const entry = sources.moduleEntries.get(`${item.moduleKey}:${item.id}`);
    return {
      role: "link-module",
      blank: item.target === "_blank",
      href: entry?.href,
      label: entry?.label || `${item.moduleKey} · ${item.id}`,
      ...(entry ? { moduleEntry: entry } : {}),
    };
  },
  none(): EditorReferenceFace {
    return { role: "none", blank: false };
  },
} satisfies Record<EditorReferenceClass["role"], (item: EditorReferenceClass, sources: EditorReferenceSources) => EditorReferenceFace>;

export function editorReferenceFace(reference: CmsEditorReference, sources: EditorReferenceSources): EditorReferenceFace {
  const item = classifyEditorReference(reference);
  return referenceFaces[item.role](item, sources);
}

export function moduleKeyFromReference(reference: string): string | undefined {
  const parsed = parseCmsReference(reference);
  return parsed?.kind === "module" ? parsed.moduleKey : undefined;
}

export function cmsResolvedModuleKey(reference: string): string {
  return moduleKeyFromReference(reference)
    ?? (reference.startsWith("module.") ? reference.slice("module.".length) : reference);
}
