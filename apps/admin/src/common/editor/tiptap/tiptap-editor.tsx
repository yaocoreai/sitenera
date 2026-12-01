import { lazy, Suspense } from 'react';

import { cn } from '@admin/common/utils/style';
import type { TiptapEditorProps } from './types';
import { t } from '@admin/common/i18n';

const TiptapEditorImpl = lazy(async () => {
  const module = await import('./tiptap-editor-impl');
  return { default: module.TiptapEditorImpl };
});

export function TiptapEditor(props: TiptapEditorProps) {
  return (
    <Suspense fallback={<div className={cn('flex items-center justify-center rounded-md border bg-muted/20 text-sm text-muted-foreground', props.fill && 'h-full min-h-0 flex-1')}
      style={props.fill ? undefined : { minHeight: props.height ?? 600 }}>{t("Loading editor…")}</div>}>
      <TiptapEditorImpl {...props} />
    </Suspense>
  );
}
