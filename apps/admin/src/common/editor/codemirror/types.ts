import type { ComponentProps } from 'react';
import type { EditorView } from '@codemirror/view';

export type CodeEditorStatus = 'loading' | 'ready' | 'error';
export type CodeEditorMode = 'edit' | 'readonly';

export type CodeEditorProps = Omit<ComponentProps<'div'>, 'defaultValue' | 'onChange'> & {
  value: string;
  onChange?: (value: string) => void;
  onBlur?: () => void;
  language?: string;
  theme?: string;
  mode?: CodeEditorMode;
  height?: number | string;
  minHeight?: number;
  placeholder?: string;
  tabSize?: number;
  lineNumbers?: boolean;
  wordWrap?: boolean;
  onStatusChange?: (status: CodeEditorStatus) => void;
  onEditorError?: (message: string) => void;
  onMount?: (view: EditorView) => void;
};
