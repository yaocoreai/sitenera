import { lazy, Suspense } from 'react';
import { cn } from '@admin/common/utils/style';
import type { RichTextEditorProps } from './types';
import { t } from '@admin/common/i18n';

const RichTextEditorImpl = lazy(async () => {
  const module = await import('./rich-text-editor-impl');
  return { default: module.RichTextEditorImpl };
});

export function RichTextEditor(props: RichTextEditorProps) {
  return <Suspense fallback={<div className={cn('flex items-center justify-center rounded-md border bg-muted/20 text-sm text-muted-foreground', props.fill && 'h-full min-h-0 flex-1')} style={props.fill ? undefined : { minHeight: props.height ?? 320 }}>{t("Loading editor…")}</div>}>
    <RichTextEditorImpl {...props} />
  </Suspense>;
}
