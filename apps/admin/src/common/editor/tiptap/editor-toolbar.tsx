import { useEditorPickerAgent } from "@admin/common/agent/editor-picker";
import type { Editor } from '@tiptap/react';
import { isAllowedUri } from '@tiptap/extension-link';
import {
  AlignCenter, AlignLeft, AlignRight, Bold, Code, CodeXml, Columns3, FileText, Heading1,
  Heading2, Heading3, Heading4, Heading5, Heading6, Highlighter, Image, Italic, Link, List, ListChecks, ListOrdered, Minus,
  Pilcrow, Quote, Redo2, RemoveFormatting, Rows3, Strikethrough, Table, TableColumnsSplit, TableRowsSplit, Trash2,
  TextAlignJustify, Underline, Undo2, Unlink, Video, Volume2,
} from 'lucide-react';
import { type ComponentType, memo, useEffect, useState } from 'react';

import { Button } from '@admin/common/ui/button';
import { Separator } from '@admin/common/ui/separator';
import { EditorLinkDialog, type EditorLinkDraft } from '../link-dialog';

import { isEmbedPlayerUrl } from '../embed-url';
import { toolbarMark, toolbarReading } from './editor-toolbar-signature';
import { editorLinkSelection } from './link-selection';
import { sameEditorContent } from './link-presentation';
import type { TiptapEditorProps, TiptapToolbarAction } from './types';
import { t } from '@admin/common/i18n';
import { msg } from "@admin/common/i18n";

interface ToolbarAction {
  label: string;
  icon: ComponentType;
  active?: boolean;
  disabled?: boolean;
  run: () => unknown | Promise<unknown>;
}

function ToolbarButton({ action }: { action: ToolbarAction }) {
  const Icon = action.icon;
  const label = t(action.label);
  return (
    <Button type='button' variant={action.active ? 'secondary' : 'ghost'} size='icon-sm'
      aria-label={label} title={label} disabled={action.disabled} onClick={() => void action.run()}>
      <Icon />
    </Button>
  );
}

function linkMark(href: string, referenceKey?: string) {
  return { type: 'link', attrs: { href, ...(referenceKey ? { 'data-cms-ref': referenceKey } : {}) } };
}

function insertMedia(editor: Editor, kind: 'video' | 'audio', url: string, referenceKey?: string) {
  const reference = referenceKey ? { 'data-cms-ref': referenceKey } : {};
  if (url.includes('youtube.com') || url.includes('youtube-nocookie.com')) {
    editor.chain().focus().insertContent({ type: 'youtube', attrs: { src: url, ...reference } }).run();
    return;
  }
  if (isEmbedPlayerUrl(url)) {
    editor.chain().focus().insertContent({ type: 'cmsEmbed', attrs: { src: url, media: kind, ...reference } }).run();
    return;
  }
  editor.chain().focus().insertContent({ type: kind === 'video' ? 'cmsVideo' : 'cmsAudio', attrs: { src: url, ...reference } }).run();
}

function promptForUrl(label: string, current = '') {
  const value = window.prompt(t(label), current);
  return value?.trim() ?? null;
}

const shownToolbar = new WeakMap<Editor, string>();
const liveToolbar = new WeakMap<Editor, string>();

function sameToolbarActions(left: readonly TiptapToolbarAction[] | undefined, right: readonly TiptapToolbarAction[] | undefined) {
  const previous = left ?? [];
  const next = right ?? [];
  return previous.length === next.length && previous.every((action, index) => action.label === next[index]?.label && action.disabled === next[index]?.disabled && action.run === next[index]?.run);
}

function EditorToolbarView({ editor, selectFile, selectLink, actions = [], presentation = false }: {
  editor: Editor;
  selectFile: TiptapEditorProps['selectFile'];
  selectLink?: TiptapEditorProps['selectLink'];
  actions?: readonly TiptapToolbarAction[];
  presentation?: boolean;
}) {
  const reading = toolbarReading(editor, true);
  const signature = reading.text;
  const active = (mark: number) => reading.on[mark] === true;
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    shownToolbar.set(editor, signature);
    liveToolbar.set(editor, signature);
  }, [editor, signature]);
  useEffect(() => {
    const refresh = () => {
      const next = toolbarReading(editor, true).text;
      liveToolbar.set(editor, next);
      if (next === shownToolbar.get(editor)) return;
      setRevision((current) => current + 1);
    };
    editor.on('transaction', refresh);
    return () => {
      editor.off('transaction', refresh);
    };
  }, [editor]);
  const [pendingLink, setPendingLink] = useState<(EditorLinkDraft & { from: number; to: number; doc: Editor['state']['doc'] }) | null>(null);
  const addLink = async () => {
    const { from, to, attrs } = editorLinkSelection(editor);
    const { doc } = editor.state;
    const range = { from, to };
    const title = from === to ? '' : doc.textBetween(from, to, '\n');
    if (selectLink) {
      const referenceKey = typeof attrs?.['data-cms-ref'] === 'string' ? attrs['data-cms-ref'] : undefined;
      if (from !== to && !editor.can().setLink({ href: '#' })) return;
      const link = await selectLink(attrs ? { title, url: typeof attrs.href === 'string' ? attrs.href : '', referenceKey } : undefined,
        () => !editor.isDestroyed && editor.isEditable && sameEditorContent(editor.state.doc, doc));
      if (!link || editor.isDestroyed || !editor.isEditable || !sameEditorContent(editor.state.doc, doc)) return;
      const attributes = {
        href: link.url,
        'data-cms-ref': link.referenceKey ?? null,
        ...(link.target ? { target: link.target, rel: link.target === '_blank' ? 'noopener noreferrer' : null } : {}),
      };
      const chain = editor.chain().focus();
      if (from === to) {
        chain.insertContentAt(from, { type: 'text', text: link.title, marks: [{ type: 'link', attrs: attributes }] }).run();
      } else {
        chain.setTextSelection(range).setLink(attributes).run();
      }
      return;
    }
    setPendingLink({
      ...range,
      doc,
      title,
      href: typeof attrs?.href === 'string' && attrs.href !== '#' ? attrs.href : '',
      target: attrs?.target === '_blank' ? '_blank' : '_self',
    });
  };
  const removeLink = () => {
    const chain = editor.chain().focus();
    if (editor.state.selection.empty) {
      const { from, to } = editorLinkSelection(editor);
      if (from !== to) chain.setTextSelection({ from, to });
    }
    return chain.unsetLink().run();
  };

  const selectFileAtAnchor = async (type: Parameters<NonNullable<TiptapEditorProps["selectFile"]>>[0]) => {
    const { doc, selection: { from, to } } = editor.state;
    const current = () => !editor.isDestroyed && editor.isEditable && sameEditorContent(editor.state.doc, doc);
    const file = await selectFile?.(type, current);
    if (!file || !current()) return null;
    editor.commands.setTextSelection({ from, to });
    return file;
  };

  const addImage = async () => {
    const file = selectFile ? await selectFileAtAnchor('image') : null;
    const url = file?.url ?? (selectFile ? undefined : promptForUrl(msg('Image URL')));
    if (url) editor.chain().focus().insertContent({ type: 'image', attrs: { src: url, alt: file?.name ?? '', ...(file?.referenceKey ? { 'data-cms-ref': file.referenceKey } : {}) } }).run();
  };

  const addVideo = async () => {
    const file = selectFile ? await selectFileAtAnchor('media') : null;
    const url = file?.url ?? (selectFile ? undefined : promptForUrl(msg('Video URL')));
    if (url) insertMedia(editor, 'video', url, file?.referenceKey);
  };

  const addFile = async () => {
    if (selectFile) {
      const file = await selectFileAtAnchor('file');
      if (!file) return;
      if (editor.schema.nodes.cmsFile) {
        editor.chain().focus().insertContent({
          type: 'cmsFile',
          attrs: { href: file.url, label: file.name, ...(file.referenceKey ? { 'data-cms-ref': file.referenceKey } : {}) },
          content: [{ type: 'text', text: file.name }],
        }).run();
        return;
      }
      editor.chain().focus().insertContent({
        type: 'text',
        text: file.name,
        marks: [linkMark(file.url, file.referenceKey)],
      }).run();
      return;
    }
    const url = promptForUrl(msg('File URL'));
    if (!url) return;
    editor.chain().focus().insertContent({
      type: 'text',
      text: url.split('/').pop() || url,
      marks: [linkMark(url)],
    }).run();
  };
  const addAudio = async () => {
    if (selectFile) {
      const file = await selectFileAtAnchor('audio');
      if (file?.url) insertMedia(editor, 'audio', file.url, file.referenceKey);
      return;
    }
    const url = promptForUrl(msg('Audio URL'));
    if (url) insertMedia(editor, 'audio', url);
  };
  const fileActions = { image: addImage, media: addVideo, file: addFile, audio: addAudio };
  useEditorPickerAgent({ enabled: editor.isEditable, openFile: selectFile ? (kind) => fileActions[kind]() : undefined,
    openLink: selectLink ? addLink : undefined });
  const linkActions: ToolbarAction[] = [
    { label: 'Link', icon: Link, active: active(toolbarMark.link), run: () => void addLink() },
    { label: msg('Remove link'), icon: Unlink, disabled: !reading.canRemoveLink, run: removeLink },
  ];
  const groups: ToolbarAction[][] = [
    [
      { label: msg('Undo'), icon: Undo2, disabled: !active(toolbarMark.undo), run: () => editor.chain().focus().undo().run() },
      { label: msg('Redo'), icon: Redo2, disabled: !active(toolbarMark.redo), run: () => editor.chain().focus().redo().run() },
    ],
    [
      { label: msg('Paragraph'), icon: Pilcrow, active: active(toolbarMark.paragraph), run: () => editor.chain().focus().setParagraph().run() },
      { label: msg('Heading 1'), icon: Heading1, active: active(toolbarMark.heading1), run: () => editor.chain().focus().toggleHeading({ level: 1 }).run() },
      { label: msg('Heading 2'), icon: Heading2, active: active(toolbarMark.heading2), run: () => editor.chain().focus().toggleHeading({ level: 2 }).run() },
      { label: msg('Heading 3'), icon: Heading3, active: active(toolbarMark.heading3), run: () => editor.chain().focus().toggleHeading({ level: 3 }).run() },
      { label: msg('Heading 4'), icon: Heading4, active: active(toolbarMark.heading4), run: () => editor.chain().focus().toggleHeading({ level: 4 }).run() },
      { label: msg('Heading 5'), icon: Heading5, active: active(toolbarMark.heading5), run: () => editor.chain().focus().toggleHeading({ level: 5 }).run() },
      { label: msg('Heading 6'), icon: Heading6, active: active(toolbarMark.heading6), run: () => editor.chain().focus().toggleHeading({ level: 6 }).run() },
      { label: msg('Blockquote'), icon: Quote, active: active(toolbarMark.blockquote), run: () => editor.chain().focus().toggleBlockquote().run() },
    ],
    [
      { label: msg('Bold'), icon: Bold, active: active(toolbarMark.bold), run: () => editor.chain().focus().toggleBold().run() },
      { label: msg('Italic'), icon: Italic, active: active(toolbarMark.italic), run: () => editor.chain().focus().toggleItalic().run() },
      { label: msg('Underline'), icon: Underline, active: active(toolbarMark.underline), run: () => editor.chain().focus().toggleUnderline().run() },
      { label: msg('Strikethrough'), icon: Strikethrough, active: active(toolbarMark.strike), run: () => editor.chain().focus().toggleStrike().run() },
      { label: msg('Inline code'), icon: Code, active: active(toolbarMark.code), run: () => editor.chain().focus().toggleCode().run() },
      { label: msg('Code block'), icon: CodeXml, active: active(toolbarMark.codeBlock), run: () => editor.chain().focus().toggleCodeBlock().run() },
      { label: 'Highlight', icon: Highlighter, active: active(toolbarMark.highlight), run: () => editor.chain().focus().toggleHighlight({ color: '#fef08a' }).run() },
      { label: msg('Clear formatting'), icon: RemoveFormatting, run: () => editor.chain().focus().unsetAllMarks().clearNodes().run() },
    ],
    [
      { label: msg('Bullet list'), icon: List, active: active(toolbarMark.bulletList), run: () => editor.chain().focus().toggleBulletList().run() },
      { label: msg('Numbered list'), icon: ListOrdered, active: active(toolbarMark.orderedList), run: () => editor.chain().focus().toggleOrderedList().run() },
      { label: msg('Task list'), icon: ListChecks, active: active(toolbarMark.taskList), run: () => editor.chain().focus().toggleTaskList().run() },
      { label: msg('Horizontal rule'), icon: Minus, run: () => editor.chain().focus().setHorizontalRule().run() },
    ],
    [
      { label: msg('Align left'), icon: AlignLeft, active: active(toolbarMark.alignLeft), run: () => editor.chain().focus().setTextAlign('left').run() },
      { label: msg('Align center'), icon: AlignCenter, active: active(toolbarMark.alignCenter), run: () => editor.chain().focus().setTextAlign('center').run() },
      { label: msg('Align right'), icon: AlignRight, active: active(toolbarMark.alignRight), run: () => editor.chain().focus().setTextAlign('right').run() },
      { label: msg('Justify'), icon: TextAlignJustify, active: active(toolbarMark.alignJustify), run: () => editor.chain().focus().setTextAlign('justify').run() },
    ],
    ...(actions.length ? [[...actions, ...(selectLink ? linkActions : []), { label: msg('Table'), icon: Table, run: () => editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run() }]] : [[
        ...linkActions,
        { label: msg('Image'), icon: Image, run: () => void addImage() },
        { label: msg('Video'), icon: Video, run: () => void addVideo() },
        { label: msg('Audio'), icon: Volume2, run: () => void addAudio() },
        { label: msg('File'), icon: FileText, run: () => void addFile() },
        { label: msg('Table'), icon: Table, run: () => editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run() },
      ]]),
    [
      { label: msg('Add table column'), icon: Columns3, disabled: !active(toolbarMark.table), run: () => editor.chain().focus().addColumnAfter().run() },
      { label: msg('Add table row'), icon: Rows3, disabled: !active(toolbarMark.table), run: () => editor.chain().focus().addRowAfter().run() },
      { label: msg('Delete table column'), icon: TableColumnsSplit, disabled: !reading.canDeleteColumn, run: () => editor.chain().focus().deleteColumn().run() },
      { label: msg('Delete table row'), icon: TableRowsSplit, disabled: !reading.canDeleteRow, run: () => editor.chain().focus().deleteRow().run() },
      { label: msg('Delete table'), icon: Trash2, disabled: !active(toolbarMark.table), run: () => editor.chain().focus().deleteTable().run() },
    ],
  ];

  return (
    <>
      <div className='flex flex-wrap items-center gap-1 border-b bg-muted/30 p-1.5' role='toolbar' aria-label={t("Rich text formatting")} data-revision={revision}>
        {groups.map((actions, index) => (
          <div className='contents' key={actions[0]?.label}>
            {index > 0 ? <Separator orientation='vertical' className='mx-0.5 h-6' /> : null}
            {actions.map((action) => <ToolbarButton action={action} key={action.label} />)}
          </div>
        ))}
        <Separator orientation='vertical' className='mx-0.5 h-6' />
        <label className='flex items-center gap-1 px-1 text-xs text-muted-foreground'>
          {t("Text color")}
          <input aria-label={t("Text color")} className='h-6 w-8 border-0 bg-transparent p-0' type='color' value={reading.color || '#111111'} onInput={(event) => editor.commands.setColor(event.currentTarget.value)} />
        </label>
        {presentation ? (
          <>
            <label className='flex items-center gap-1 px-1 text-xs text-muted-foreground'>
              {t("Highlight")}<input aria-label={t("Highlight color")} className='h-6 w-8 border-0 bg-transparent p-0' type='color' value={reading.highlight || '#fef08a'} onChange={(event) => editor.chain().focus().setHighlight({ color: event.target.value }).run()} />
            </label>
            <select aria-label={t("Font")} className='h-7 rounded-md border bg-background px-1 text-xs' value={reading.fontFamily} onChange={(event) => event.target.value ? editor.chain().focus().setFontFamily(event.target.value).run() : editor.chain().focus().unsetFontFamily().run()}>
              <option value=''>{t("Font")}</option>
              <option value='ui-sans-serif, system-ui, sans-serif'>{t("Sans")}</option>
              <option value='ui-serif, Georgia, serif'>{t("Serif")}</option>
              <option value='ui-monospace, SFMono-Regular, monospace'>{t("Mono")}</option>
            </select>
            <select aria-label={t("Font size")} className='h-7 rounded-md border bg-background px-1 text-xs' value={reading.fontSize} onChange={(event) => event.target.value ? editor.chain().focus().setFontSize(event.target.value).run() : editor.chain().focus().unsetFontSize().run()}>
              <option value=''>{t("Size")}</option>
              {['12px', '14px', '16px', '18px', '24px', '32px'].map((size) => <option key={size} value={size}>{size}</option>)}
            </select>
            <select aria-label={t("Code language")} className='h-7 rounded-md border bg-background px-1 text-xs' value={reading.language} onChange={(event) => editor.chain().focus().setCodeBlock({ language: event.target.value }).run()}>
              <option value=''>{t("Code language")}</option>
              {['typescript', 'javascript', 'json', 'css', 'html', 'markdown'].map((language) => <option key={language} value={language}>{language}</option>)}
            </select>
          </>
        ) : null}
      </div>
      {pendingLink ? (
        <EditorLinkDialog
          open
          initial={pendingLink}
          validateHref={(href) => Boolean(isAllowedUri(href))}
          onOpenChange={(open) => {
            if (!open) setPendingLink(null);
          }}
          onConfirm={(link) => {
            if (!editor.isEditable || !sameEditorContent(editor.state.doc, pendingLink.doc)) return;
            const attrs = {
              href: link.href,
              target: link.target,
              rel: link.target === '_blank' ? 'noopener noreferrer' : null,
            };
            if (pendingLink.from !== pendingLink.to && link.title === pendingLink.title.trim()) {
              editor.chain().focus().setTextSelection({ from: pendingLink.from, to: pendingLink.to }).setLink(attrs).run();
              return;
            }
            editor.chain().focus().insertContentAt(
              { from: pendingLink.from, to: pendingLink.to },
              { type: 'text', text: link.title, marks: [{ type: 'link', attrs }] },
            ).run();
          }}
        />
      ) : null}
    </>
  );
}

export const EditorToolbar = memo(EditorToolbarView, (previous, next) => {
  if (previous.editor !== next.editor || Boolean(previous.presentation) !== Boolean(next.presentation)) return false;
  if (Boolean(previous.selectFile) !== Boolean(next.selectFile) || Boolean(previous.selectLink) !== Boolean(next.selectLink)) return false;
  if (!sameToolbarActions(previous.actions, next.actions)) return false;
  const shown = shownToolbar.get(next.editor);
  const live = liveToolbar.get(next.editor);
  return shown != null && shown === live;
});
