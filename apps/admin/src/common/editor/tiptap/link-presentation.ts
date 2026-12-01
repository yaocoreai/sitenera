import type { Editor, MarkViewRendererProps } from '@tiptap/core';
import { isAllowedUri } from '@tiptap/extension-link';
import { DOMSerializer, Fragment, Slice, type MarkType, type Node as ProseMirrorNode } from '@tiptap/pm/model';
import { NodeSelection } from '@tiptap/pm/state';
import { Transform } from '@tiptap/pm/transform';

type LinkAddress = string | null;
type LinkView = (href: LinkAddress | undefined) => void;
type LinkPresentation = {
  hrefs: Map<string, LinkAddress>;
  views: Map<string, Set<LinkView>>;
};

const presentations = new WeakMap<Editor, LinkPresentation>();
const presentationOrigins = new WeakMap<ProseMirrorNode, ProseMirrorNode>();
const mediaAddressFields = new Map<string, readonly string[]>([
  ['image', ['src', 'alt']],
  ['youtube', ['src']],
  ['cmsVideo', ['src']],
  ['cmsAudio', ['src']],
  ['cmsEmbed', ['src']],
  ['cmsFile', ['href', 'label']],
]);

function presentationFor(editor: Editor) {
  let presentation = presentations.get(editor);
  if (!presentation) {
    presentation = { hrefs: new Map(), views: new Map() };
    presentations.set(editor, presentation);
  }
  return presentation;
}

export function cmsLinkAddress(editor: Editor, key: string) {
  return presentations.get(editor)?.hrefs.get(key);
}

export function hasCmsLinkPresentation(editor: Editor) {
  return Boolean(presentations.get(editor)?.hrefs.size);
}

function setAddresses(editor: Editor, hrefs: Map<string, LinkAddress>) {
  const presentation = presentationFor(editor);
  for (const [key, views] of presentation.views) {
    const href = hrefs.get(key);
    if (presentation.hrefs.get(key) === href) continue;
    for (const view of views) view(href);
  }
  presentation.hrefs = hrefs;
}

export function clearCmsLinkPresentation(editor: Editor) {
  if (hasCmsLinkPresentation(editor)) setAddresses(editor, new Map());
}

function referenceMediaFields(node: ProseMirrorNode) {
  const key = node.attrs['data-cms-ref'];
  return typeof key === 'string' && key ? mediaAddressFields.get(node.type.name) : undefined;
}

function playerMediaKind(node: ProseMirrorNode) {
  if (node.type.name === 'cmsEmbed') return node.attrs.media;
  if (node.type.name === 'youtube' || node.type.name === 'cmsVideo') return 'video';
  if (node.type.name === 'cmsAudio') return 'audio';
}

function isResolvedPlayer(previous: ProseMirrorNode, next: ProseMirrorNode) {
  const kind = playerMediaKind(previous);
  return Boolean(kind) && playerMediaKind(next) === kind && previous.isLeaf && next.isLeaf
    && (!previous.attrs.src || previous.attrs.src === '#')
    && typeof next.attrs.src === 'string' && Boolean(next.attrs.src) && next.attrs.src !== '#';
}

function withoutResolvedAttributes(doc: ProseMirrorNode, type: MarkType) {
  const content = new Transform(doc);
  doc.descendants((node, pos) => {
    const mark = type.isInSet(node.marks);
    if (mark && mark.attrs['data-cms-ref'] && mark.attrs.href !== null) {
      content.addMark(pos, pos + node.nodeSize, type.create({ ...mark.attrs, href: null }));
    }
    for (const field of referenceMediaFields(node) ?? []) {
      if (node.attrs[field] !== null) content.setNodeAttribute(pos, field, null);
    }
  });
  return content.doc;
}

export function sameEditorContent(left: ProseMirrorNode, right: ProseMirrorNode) {
  return (presentationOrigins.get(left) ?? left) === (presentationOrigins.get(right) ?? right);
}

export function applyCmsReferencePresentation(editor: Editor, next: ProseMirrorNode) {
  const type = editor.state.schema.marks.link;
  if (!type) return false;
  const current = editor.state.doc;
  const hrefs = new Map<string, LinkAddress>();
  const media = editor.state.tr;
  next.descendants((node, pos) => {
    const attrs = type.isInSet(node.marks)?.attrs;
    const key = attrs?.['data-cms-ref'];
    const href = attrs?.href;
    if (typeof key === 'string' && typeof href === 'string') {
      if (href === '') hrefs.set(key, null);
      else if (href !== '#' && isAllowedUri(href)) hrefs.set(key, href);
    }
    const fields = referenceMediaFields(node);
    if (!fields) return;
    const previous = current.nodeAt(pos);
    if (!previous || previous.attrs['data-cms-ref'] !== node.attrs['data-cms-ref']) return;
    if (previous.type !== node.type) {
      if (isResolvedPlayer(previous, node)) media.replaceWith(pos, pos + previous.nodeSize, node);
      return;
    }
    for (const field of fields) {
      const value = node.attrs[field];
      if (typeof value === 'string' && value && value !== previous.attrs[field]) media.setNodeAttribute(pos, field, value);
    }
  });
  if (!hrefs.size && !media.docChanged) return false;
  if (!withoutResolvedAttributes(media.doc, type).eq(withoutResolvedAttributes(next, type))) return false;
  if (hrefs.size) setAddresses(editor, new Map([...(presentations.get(editor)?.hrefs ?? []), ...hrefs]));
  if (media.docChanged) {
    const selection = editor.state.selection;
    if (selection instanceof NodeSelection && !media.selection.eq(selection)) {
      media.setSelection(NodeSelection.create(media.doc, selection.from));
    }
    presentationOrigins.set(media.doc, presentationOrigins.get(current) ?? current);
    editor.view.dispatch(media.setMeta('addToHistory', false)
      .setMeta('preventUpdate', true)
      .setMeta('preventAutolink', true)
      .setMeta('skipTrailingNode', true));
  }
  return true;
}

export function withCopiedCmsLinkAddresses(editor: Editor, slice: Slice) {
  const hrefs = presentations.get(editor)?.hrefs;
  const type = editor.state.schema.marks.link;
  if (!hrefs?.size || !type) return slice;
  const copyNode = (node: ProseMirrorNode): ProseMirrorNode => {
    const copied = node.childCount ? node.copy(Fragment.fromArray(node.children.map(copyNode))) : node;
    const mark = type.isInSet(copied.marks);
    const href = mark ? hrefs.get(mark.attrs['data-cms-ref']) : undefined;
    return mark && href !== undefined && href !== mark.attrs.href
      ? copied.mark(type.create({ ...mark.attrs, href }).addToSet(copied.marks))
      : copied;
  };
  return new Slice(Fragment.fromArray(slice.content.content.map(copyNode)), slice.openStart, slice.openEnd);
}

export function cmsLinkMarkView({ editor, mark, inline, view }: MarkViewRendererProps) {
  const output = DOMSerializer.renderSpec(view.dom.ownerDocument, mark.type.spec.toDOM!(mark, inline));
  const dom = output.dom as HTMLAnchorElement;
  const contentDOM = output.contentDOM ?? dom;
  const key = mark.attrs['data-cms-ref'];
  if (typeof key !== 'string') return { dom, contentDOM };
  const presentation = presentationFor(editor);
  const original = dom.getAttribute('href') || null;
  const setHref: LinkView = (href) => {
    const address = href === undefined ? original : href;
    if (dom.getAttribute('href') === address) return;
    if (address === null) dom.removeAttribute('href');
    else dom.setAttribute('href', address);
  };
  const views = presentation.views.get(key) ?? new Set<LinkView>();
  presentation.views.set(key, views);
  views.add(setHref);
  setHref(presentation.hrefs.get(key));
  return {
    dom,
    contentDOM,
    ignoreMutation: (mutation: { type: string; target: Node; attributeName?: string | null }) =>
      mutation.type === 'attributes' && mutation.target === dom && mutation.attributeName === 'href',
    destroy: () => {
      views.delete(setHref);
      if (!views.size) presentation.views.delete(key);
    },
  };
}
