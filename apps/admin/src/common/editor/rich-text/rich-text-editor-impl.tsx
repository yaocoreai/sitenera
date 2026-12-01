import { t, msg } from "@admin/common/i18n";
import { EditorContent, useEditor } from '@tiptap/react';
import { createDocument } from '@tiptap/core';
import { useEffect, useRef, useState } from 'react';
import { SERVICE_ORIGIN } from '@admin/api/http/origin';
import { cn } from '@admin/common/utils/style';
import { EditorTextCount } from '@admin/common/editor/editor-text-count';
import { EditorToolbar } from '@admin/common/editor/tiptap/editor-toolbar';
import { tiptapEditorContentClassName } from '@admin/common/editor/tiptap/editor-content-style';
import { applyCmsReferencePresentation, clearCmsLinkPresentation, hasCmsLinkPresentation } from '@admin/common/editor/tiptap/link-presentation';
import { fromEditorDocument, isNativeRichText, sameEditingRichText, takeEditorRichText, toTiptapDocument } from './codec';
import { richTextExtensions } from './extensions';
import type { RichTextEditorProps, RichTextNode } from './types';

export function RichTextEditorImpl({ value, onChange, onBlur, disabled = false, height = 320, fill = false, placeholder, toolbarActions, selectFile, selectLink }: RichTextEditorProps) {
  const emitted = useRef<readonly RichTextNode[]>(value);
  const [initialDocument] = useState(() => {
    try {
      return { document: toTiptapDocument(value), error: null, native: isNativeRichText(value) };
    } catch (cause) {
      return { document: toTiptapDocument([]), error: cause instanceof Error ? cause.message : msg('Unable to load RichText.'), native: false };
    }
  });
  const native = useRef(initialDocument.native);
  const [error, setError] = useState<string | null>(initialDocument.error);
  const editor = useEditor({
    immediatelyRender: false,
    extensions: richTextExtensions(placeholder ?? '', SERVICE_ORIGIN),
    content: initialDocument.document,
    editable: !disabled,
    onUpdate: ({ editor: current }) => {
      const previous = emitted.current;
      try {
        const parsed = fromEditorDocument(current.state.doc);
        const taken = takeEditorRichText(native.current, previous, parsed);
        native.current = taken.native;
        const next = taken.content;
        if (next !== parsed) current.commands.setContent(toTiptapDocument(next), { emitUpdate: false });
        emitted.current = next;
        setError(null);
        onChange?.(next);
      } catch (cause) {
        current.commands.setContent(toTiptapDocument(previous), { emitUpdate: false });
        setError(cause instanceof Error ? cause.message : msg('Unable to serialize RichText.'));
      }
    },
    onBlur,
    editorProps: { attributes: { class: 'tiptap-content min-h-full p-4 outline-none' } },
  });

  useEffect(() => editor?.setEditable(!disabled, false), [disabled, editor]);
  useEffect(() => {
    if (!editor) return;
    const same = sameEditingRichText(emitted.current, value);
    if (same && !hasCmsLinkPresentation(editor)) return;
    const next = toTiptapDocument(value);
    let active = true;
    const updateError = (message: string | null) => queueMicrotask(() => { if (active) setError(message); });
    try {
      const document = createDocument(next, editor.schema, editor.options.parseOptions);
      if (!applyCmsReferencePresentation(editor, document)) {
        if (same) return;
        clearCmsLinkPresentation(editor);
        editor.commands.setContent(document, { emitUpdate: false });
      }
      emitted.current = value;
      native.current = isNativeRichText(value);
      updateError(null);
    } catch (cause) {
      updateError(cause instanceof Error ? cause.message : msg('Unable to load RichText.'));
    }
    return () => { active = false; };
  }, [editor, value]);
  if (!editor) return null;
  return <div className={cn('overflow-hidden rounded-md border bg-background', fill && 'flex h-full min-h-0 flex-1 flex-col')}>
    {!disabled ? <EditorToolbar editor={editor} selectFile={selectFile} selectLink={selectLink} actions={toolbarActions} /> : null}
    <EditorContent editor={editor} className={cn(tiptapEditorContentClassName, fill && 'min-h-0 flex-1')} style={fill ? undefined : { height }} />
    {error ? <p role='alert' className='border-t px-3 py-2 text-sm text-destructive'>{t(error)}</p> : null}
    <EditorTextCount editor={editor} />
  </div>;
}
