import Color from '@tiptap/extension-color';
import FontFamily from '@tiptap/extension-font-family';
import Highlight from '@tiptap/extension-highlight';
import Placeholder from '@tiptap/extension-placeholder';
import { TableKit } from '@tiptap/extension-table';
import TaskItem from '@tiptap/extension-task-item';
import TaskList from '@tiptap/extension-task-list';
import TextAlign from '@tiptap/extension-text-align';
import { FontSize, TextStyle } from '@tiptap/extension-text-style';
import { createDocument } from '@tiptap/core';
import { EditorContent, useEditor } from '@tiptap/react';
import { useEffect, useRef } from 'react';
import { SERVICE_ORIGIN } from '@admin/api/http/origin';

import { EditorTextCount } from '@admin/common/editor/editor-text-count';
import { cn } from '@admin/common/utils/style';
import { EditorToolbar } from './editor-toolbar';
import { tiptapEditorContentClassName } from './editor-content-style';
import { CmsAudio, CmsEmbed, CmsImage, CmsLink, CmsStarterKit, CmsToggle, CmsVideo, CmsYoutube } from './cms-native';
import { htmlFromEditor } from './editor-html';
import { applyCmsReferencePresentation, clearCmsLinkPresentation, hasCmsLinkPresentation } from './link-presentation';
import type { TiptapEditorProps } from './types';

function withoutResolvedAddresses(html: string) {
  return html.replace(
    /<([A-Za-z][A-Za-z0-9-]*)([^>]*\sdata-cms-ref=(?:"[A-Za-z0-9_-]+"|'[A-Za-z0-9_-]+')[^>]*)>/g,
    (_source, tag: string, attributes: string) =>
      `<${tag}${attributes.replace(/\s(?:src|href|aria-label|alt)=(?:"[^"]*"|'[^']*')/gi, '')}>`,
  );
}

function referenceAddresses(html: string) {
  const addresses = new Map<string, string>();
  for (const match of html.matchAll(/<[^>]*\sdata-cms-ref=(?:"([A-Za-z0-9_-]+)"|'([A-Za-z0-9_-]+)')[^>]*>/g)) {
    const key = match[1] ?? match[2] ?? '';
    const address = match[0].match(/\s(src|href)=(?:"([^"]*)"|'([^']*)')/i);
    const value = address?.[2] ?? address?.[3];
    if (value || address?.[1]?.toLowerCase() === 'href') addresses.set(key, value ?? '');
  }
  return addresses;
}

function sameHtmlEditorSnapshot(current: string, value: string) {
  return current === value || (withoutResolvedAddresses(current) === withoutResolvedAddresses(value) && hasResolvedAddresses(current, value));
}

function hasResolvedAddresses(current: string, next: string) {
  const currentAddresses = referenceAddresses(current);
  for (const [key, address] of referenceAddresses(next)) {
    if (currentAddresses.get(key) !== address) return false;
  }
  return true;
}

export function TiptapEditorImpl({ value, onChange, onBlur, disabled = false, height = 600, fill = false,
  placeholder, selectFile, selectLink }: TiptapEditorProps) {
  const emitted = useRef<string | undefined>(undefined);
  const editor = useEditor({
    immediatelyRender: false,
    extensions: [
      CmsStarterKit,
      CmsLink.configure({ openOnClick: false, defaultProtocol: 'https', previewBaseUrl: SERVICE_ORIGIN }),
      TextStyle,
      Color,
      FontFamily,
      FontSize,
      Highlight.configure({ multicolor: true }),
      CmsImage.configure({ allowBase64: false }),
      CmsYoutube.configure({ controls: true, nocookie: true }),
      CmsVideo,
      CmsAudio,
      CmsEmbed,
      CmsToggle,
      TaskList,
      TaskItem.configure({ nested: true }),
      TableKit.configure({ table: { resizable: true } }),
      TextAlign.configure({ types: ['heading', 'paragraph'] }),
      Placeholder.configure({ placeholder: placeholder ?? '' }),
    ],
    content: value,
    editable: !disabled,
    onUpdate: ({ editor: currentEditor }) => {
      const html = htmlFromEditor(currentEditor);
      emitted.current = html;
      onChange(html);
    },
    onBlur,
    editorProps: { attributes: { class: 'tiptap-content min-h-full p-4 outline-none' } },
  });

  useEffect(() => editor?.setEditable(!disabled, false), [disabled, editor]);
  useEffect(() => {
    if (!editor) return;
    const known = emitted.current;
    const same = known !== undefined && sameHtmlEditorSnapshot(known, value)
      || sameHtmlEditorSnapshot(htmlFromEditor(editor), value);
    if (same && !hasCmsLinkPresentation(editor)) return;
    const next = value.includes('data-cms-ref') ? createDocument(value, editor.schema, editor.options.parseOptions) : undefined;
    if (next && applyCmsReferencePresentation(editor, next)) {
      emitted.current = value;
      return;
    }
    if (same) return;
    clearCmsLinkPresentation(editor);
    editor.commands.setContent(next ?? value, { emitUpdate: false });
    emitted.current = value;
  }, [editor, value]);

  if (!editor) return null;

  return (
    <div className={cn('overflow-hidden rounded-md border bg-background', fill && 'flex h-full min-h-0 flex-1 flex-col')}>
      {!disabled ? <EditorToolbar editor={editor} selectFile={selectFile} selectLink={selectLink} presentation /> : null}
      <EditorContent editor={editor}
        className={cn(tiptapEditorContentClassName, fill && 'min-h-0 flex-1')}
        style={fill ? undefined : { height }} />
      <EditorTextCount editor={editor} />
    </div>
  );
}
