import { getMarkRange, type Editor } from '@tiptap/core';
import { cmsLinkAddress } from './link-presentation';

export function editorLinkSelection(editor: Editor) {
  const { doc, schema, selection } = editor.state;
  const { from, to, $from, empty } = selection;
  const type = schema.marks.link;
  const link = type && getMarkRange($from, type);
  const markAttrs = link && to <= link.to
    ? type.isInSet(doc.resolve(link.from).nodeAfter?.marks ?? [])?.attrs
    : undefined;
  const key = markAttrs?.['data-cms-ref'];
  const href = typeof key === 'string' ? cmsLinkAddress(editor, key) : undefined;
  const attrs = href !== undefined ? { ...markAttrs, href: href ?? '' } : markAttrs;
  return { from: empty && link && attrs ? link.from : from, to: empty && link && attrs ? link.to : to, attrs };
}
