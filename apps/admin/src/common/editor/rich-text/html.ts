import { Editor } from '@tiptap/core';

import { fromTiptapDocument, toTiptapDocument } from './codec';
import { richTextExtensions } from './extensions';
import type { RichTextNode } from './types';
import { msg } from "@admin/common/i18n";

let editor: Editor | undefined;

function richHtmlEditor() {
  if (typeof document === 'undefined') {
    throw new Error(msg('Rich text HTML is only available in the browser.'));
  }
  editor ??= new Editor({
    element: document.createElement('div'),
    extensions: richTextExtensions(),
    content: { type: 'doc', content: [{ type: 'paragraph' }] },
  });
  return editor;
}

export function richTextToHtml(nodes: readonly RichTextNode[]) {
  const current = richHtmlEditor();
  current.commands.setContent(toTiptapDocument(nodes), { emitUpdate: false });
  return current.getHTML();
}

export function htmlToRichText(html: string) {
  const current = richHtmlEditor();
  current.commands.setContent(html, { emitUpdate: false });
  return fromTiptapDocument(current.getJSON());
}
