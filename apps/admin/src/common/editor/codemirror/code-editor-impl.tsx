import { basicSetup } from 'codemirror';
import { Compartment, EditorState } from '@codemirror/state';
import { EditorView, keymap, lineNumbers as lineNumbersExtension, placeholder as placeholderExtension } from '@codemirror/view';
import { indentWithTab } from '@codemirror/commands';
import { oneDark } from '@codemirror/theme-one-dark';
import { useEffect, useRef } from 'react';

import { cn } from '@admin/common/utils/style';
import { loadCodeMirrorLanguage } from './language';
import { textAfterChanges } from './text-after-changes';
import type { CodeEditorProps } from './types';
import { msg } from "@admin/common/i18n";

function createSizeTheme(height: CodeEditorProps['height'], minHeight: number) {
  return EditorView.theme({
    '&': {
      height: height === undefined ? 'auto' : '100%',
      minHeight: `${minHeight}px`,
    },
    '.cm-scroller': {
      minHeight: height === undefined ? `${minHeight}px` : '100%',
    },
  });
}

export function CodeEditorImpl({
  value, onChange, onBlur, language = 'plaintext', theme = 'dark', mode = 'edit',
  height, minHeight = 240, placeholder, tabSize = 2, lineNumbers = true, wordWrap = false,
  onStatusChange, onEditorError, onMount, className, ...props
}: CodeEditorProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const languageSlot = useRef(new Compartment());
  const editableSlot = useRef(new Compartment());
  const themeSlot = useRef(new Compartment());
  const sizeSlot = useRef(new Compartment());
  const listenerRef = useRef({ onChange, onBlur });
  const emitted = useRef<string | undefined>(undefined);

  useEffect(() => {
    listenerRef.current = { onChange, onBlur };
  }, [onBlur, onChange]);

  useEffect(() => {
    if (!hostRef.current) return;
    try {
      emitted.current = value;
      const view = new EditorView({
        parent: hostRef.current,
        state: EditorState.create({
          doc: value,
          extensions: [
            basicSetup,
            keymap.of([indentWithTab]),
            EditorState.tabSize.of(tabSize),
            languageSlot.current.of([]),
            editableSlot.current.of(EditorView.editable.of(mode === 'edit')),
            themeSlot.current.of(theme === 'light' || theme === 'vs' ? [] : oneDark),
            sizeSlot.current.of(createSizeTheme(height, minHeight)),
            lineNumbers ? lineNumbersExtension() : [],
            wordWrap ? EditorView.lineWrapping : [],
            placeholder ? placeholderExtension(placeholder) : [],
            EditorView.updateListener.of((update) => {
              if (update.docChanged) {
                const previous = emitted.current;
                const next = previous === undefined
                  ? update.state.doc.toString()
                  : textAfterChanges(previous, update.changes, update.startState.doc.length) ?? update.state.doc.toString();
                emitted.current = next;
                listenerRef.current.onChange?.(next);
              }
              if (update.focusChanged && !update.view.hasFocus) listenerRef.current.onBlur?.();
            }),
          ],
        }),
      });
      viewRef.current = view;
      onMount?.(view);
      onStatusChange?.('ready');
      return () => { view.destroy(); viewRef.current = null; };
    } catch (error) {
      const message = error instanceof Error ? error.message : msg('Failed to initialize CodeMirror.');
      onEditorError?.(message);
      onStatusChange?.('error');
    }
  // The editor instance is created once; dynamic inputs are applied through compartments below.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const view = viewRef.current;
    if (!view || emitted.current === value) return;
    const current = view.state.doc.toString();
    if (current === value) {
      emitted.current = value;
      return;
    }
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: value } });
    emitted.current = value;
  }, [value]);

  useEffect(() => {
    let active = true;
    void loadCodeMirrorLanguage(language).then((extension) => {
      if (!active || !viewRef.current) return;
      viewRef.current.dispatch({ effects: [
        languageSlot.current.reconfigure(extension),
        editableSlot.current.reconfigure(EditorView.editable.of(mode === 'edit')),
        themeSlot.current.reconfigure(theme === 'light' || theme === 'vs' ? [] : oneDark),
      ] });
    });
    return () => { active = false; };
  }, [language, mode, theme]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({ effects: sizeSlot.current.reconfigure(createSizeTheme(height, minHeight)) });
  }, [height, minHeight]);

  return <div {...props} ref={hostRef} className={cn('overflow-auto rounded-md border bg-background text-sm', className)} style={{ height, minHeight }} />;
}
