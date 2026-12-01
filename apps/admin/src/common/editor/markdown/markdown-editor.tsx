import { useEditorPickerAgent } from "@admin/common/agent/editor-picker";
import type { PickerGuard } from "@admin/common/agent/picker";
import { useEffect, useRef, useState } from 'react';
import type { Text } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { Code2, Eye, FileText, Image, Link, PencilLine, Video, Volume2 } from 'lucide-react';
import { markdownAssetSnippet, type MarkdownAsset, type MarkdownAssetKind } from '@admin/common/editor/markdown/assets';
import { MarkdownContent } from '@admin/common/editor/markdown/markdown-content';
import { CodeEditor } from '@admin/common/editor/codemirror';
import { Button } from '@admin/common/ui/button';
import { Card, CardContent } from '@admin/common/ui/card';
import { LabelIconTooltip } from '@admin/common/form/label-icon-tooltip';
import { t } from '@admin/common/i18n';
import { SERVICE_ORIGIN } from '@admin/api/http/origin';
import { EditorLinkDialog } from '../link-dialog';
import { isMarkdownLinkHref, markdownLinkSnippet } from './link';
import { planMarkdownLinks } from './link-selection';
import { msg } from "@admin/common/i18n";

export type MarkdownEditorFileKind = 'file' | 'image' | 'media' | 'audio';

type MarkdownEditorFile = {
  name: string;
  referenceKey?: string;
};

type MarkdownEditSnapshot = { view: EditorView; doc: Text; from: number; to: number };
type MarkdownEdit = { from: number; to: number; insert: string };

type Props = {
  value: string;
  onChange: (value: string) => void;
  onBlur?: () => void;
  readOnly?: boolean;
  minHeight?: number;
  placeholder?: string;
  previewBaseUrl?: string;
  assets?: ReadonlyMap<string, MarkdownAsset>;
  selectFile?: (type: MarkdownEditorFileKind, current?: PickerGuard) => Promise<MarkdownEditorFile | null>;
  selectLink?: (referenceKey?: string, current?: PickerGuard) => Promise<{ title: string; referenceKey: string } | null>;
};

const assetButtons = [
  { type: 'image', label: msg('Image'), icon: Image },
  { type: 'media', label: msg('Video'), icon: Video },
  { type: 'audio', label: msg('Audio'), icon: Volume2 },
  { type: 'file', label: msg('File'), icon: FileText },
] as const satisfies ReadonlyArray<{ type: MarkdownEditorFileKind; label: string; icon: typeof Image }>;

function Preview({ value, baseUrl, assets }: { value: string; baseUrl: string; assets?: ReadonlyMap<string, MarkdownAsset> }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDraft(value), 250);
    return () => clearTimeout(timer);
  }, [value]);
  return <div className="min-w-0 overflow-auto p-4">
    <MarkdownContent value={draft} baseUrl={baseUrl} assets={assets} diagrams />
  </div>;
}

export function MarkdownEditor({ value, onChange, onBlur, readOnly, minHeight = 480, placeholder, previewBaseUrl = SERVICE_ORIGIN, assets, selectFile, selectLink }: Props) {
  const [mode, setMode] = useState<'edit' | 'preview'>('edit');
  const [pendingLink, setPendingLink] = useState<MarkdownEditSnapshot | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const latest = useRef({ value, text: value, readOnly });
  if (latest.current.value !== value) latest.current = { value, text: value, readOnly };
  else latest.current.readOnly = readOnly;
  const snapshot = (): MarkdownEditSnapshot | undefined => {
    const view = viewRef.current;
    if (!view) return;
    const { doc, selection: { main: { from, to } } } = view.state;
    return { view, doc, from, to };
  };
  const selectionIsCurrent = ({ view, doc }: MarkdownEditSnapshot) =>
    !latest.current.readOnly && viewRef.current === view && view.dom.isConnected && view.state.doc === doc;
  const applyEdits = (snapshot: MarkdownEditSnapshot, edits: MarkdownEdit[]) => {
    if (!selectionIsCurrent(snapshot)) return;
    const { view, doc } = snapshot;
    const changed = edits.filter(({ from, to, insert }) => doc.sliceString(from, to) !== insert);
    const last = changed.at(-1);
    if (!last) return;
    const changes = view.state.changes(changed);
    view.dispatch({ changes, selection: { anchor: changes.mapPos(last.to, 1) } });
    view.focus();
  };
  const addLink = async () => {
    const selection = snapshot();
    if (!selection) return;
    if (!selectLink) {
      setPendingLink(selection);
      return;
    }
    const plan = planMarkdownLinks(selection.doc.toString(), selection);
    if (!plan.edits.length) return;
    const link = await selectLink(plan.referenceKey, () => selectionIsCurrent(selection));
    if (!link || link.referenceKey === plan.referenceKey) return;
    const destination = `cms-ref:${link.referenceKey}`;
    applyEdits(selection, plan.edits.map(({ from, to, write }) => ({ from, to, insert: write(destination, link.title) })));
  };
  const addAsset = async (type: MarkdownEditorFileKind) => {
    const selection = snapshot();
    if (!selection) return;
    const file = await selectFile?.(type, () => selectionIsCurrent(selection));
    if (!file?.referenceKey) return;
    const { from, to, doc } = selection;
    const prefix = from > 0 && doc.sliceString(from - 1, from) !== "\n" ? "\n\n" : "";
    const kind: MarkdownAssetKind = type === 'media' ? 'video' : type;
    const insert = `${prefix}${markdownAssetSnippet(kind, file.referenceKey, file.name)}\n`;
    applyEdits(selection, [{ from, to, insert }]);
  };
  useEditorPickerAgent({ enabled: !readOnly && mode === "edit", openFile: selectFile ? addAsset : undefined, openLink: selectLink ? addLink : undefined });
  return (
    <Card className="gap-0 overflow-hidden rounded-md py-0">
      <div className="flex items-center justify-between border-b bg-muted/30 px-3 py-1.5" aria-label={t('Markdown editor')}>
        <div className="flex items-center gap-1.5 font-mono text-xs font-semibold tracking-wider text-muted-foreground">
          <Code2 className="size-3.5" />
          <span>Markdown</span>
        </div>
        <div className="flex items-center gap-1">
          {mode === 'edit' && <LabelIconTooltip label="Add link">
            <Button type="button" size="icon-xs" variant="ghost" aria-label={t('Add link')} disabled={readOnly} onClick={() => void addLink()}>
              <Link />
            </Button>
          </LabelIconTooltip>}
          {selectFile ? assetButtons.map(({ type, label, icon: Icon }) => (
            <LabelIconTooltip key={type} label={label}>
              <Button type="button" size="icon-xs" variant="ghost" aria-label={t(label)} disabled={readOnly} onClick={() => void addAsset(type)}>
                <Icon />
              </Button>
            </LabelIconTooltip>
          )) : null}
          {([
            { value: 'edit', label: 'Edit', icon: PencilLine },
            { value: 'preview', label: 'Preview', icon: Eye },
          ] as const).map(({ value: item, label, icon: Icon }) => (
            <LabelIconTooltip key={item} label={label}>
              <Button type="button" size="icon-xs" variant={mode === item ? 'secondary' : 'ghost'} aria-label={t(label)} aria-pressed={mode === item} onClick={() => setMode(item)}>
                <Icon />
              </Button>
            </LabelIconTooltip>
          ))}
        </div>
      </div>
      <CardContent className="grid min-w-0 overflow-hidden p-0" style={{ height: minHeight, maxHeight: '65vh' }}>
        <div className={mode === 'edit' ? 'min-h-0' : 'hidden'}>
          <CodeEditor className="min-w-0 rounded-none border-0" value={value} onChange={(text) => { latest.current.text = text; onChange(text); }} onBlur={onBlur} language="markdown" mode={readOnly ? 'readonly' : 'edit'} height="100%" minHeight={0} wordWrap onMount={(editor) => { viewRef.current = editor; editor.contentDOM.setAttribute('aria-label', t('Markdown source')); }} placeholder={placeholder} />
        </div>
        {mode === 'preview' && <Preview value={latest.current.text} baseUrl={previewBaseUrl} assets={assets} />}
      </CardContent>
      {pendingLink && <EditorLinkDialog
        open
        showTarget={false}
        validateHref={isMarkdownLinkHref}
        initial={{ title: pendingLink.doc.sliceString(pendingLink.from, pendingLink.to), href: '', target: '_self' }}
        onOpenChange={(open) => { if (!open) setPendingLink(null); }}
        onConfirm={({ title, href }) => applyEdits(pendingLink, [{ from: pendingLink.from, to: pendingLink.to, insert: markdownLinkSnippet(title, href) }])}
      />}
    </Card>
  );
}
