import { lazy, Suspense } from 'react';
import type { CodeEditorProps } from './types';

const CodeEditorImpl = lazy(() => import('./code-editor-impl').then((module) => ({ default: module.CodeEditorImpl })));

export function CodeEditor(props: CodeEditorProps) {
  return <Suspense fallback={<div className='min-h-60 animate-pulse rounded-md border bg-muted/30' />}><CodeEditorImpl {...props} /></Suspense>;
}
