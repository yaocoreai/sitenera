import { Code2 } from 'lucide-react';
import { useState } from 'react';

import { CodeEditor } from '@admin/common/editor/codemirror';
import { LabelIconTooltip } from '@admin/common/form/label-icon-tooltip';
import { Button } from '@admin/common/ui/button';
import { PageSheet } from '@admin/common/shell/page-sheet';
import { t, useUiText } from '@admin/common/i18n';


/** Editable HTML source beside the expand button, using the same sheet. */
export function EditorSourceButton({
  label,
  getHtml,
  disabled,
  onChange,
}: {
  label: string;
  getHtml: () => string;
  disabled?: boolean;
  onChange: (html: string) => void | string;
}) {
  const uiText = useUiText();
  const [html, setHtml] = useState<string | null>(null);

  const actionLabel = t("Edit {label} source", { label: uiText(label) });
  return (
    <>
      <LabelIconTooltip label={actionLabel}>
        <Button
          type="button"
          variant="outline"
          size="icon-xs"
          disabled={disabled}
          aria-label={actionLabel}
          onClick={() => setHtml(getHtml())}
        >
          <Code2 />
        </Button>
      </LabelIconTooltip>
      <PageSheet
        open={html !== null}
        onOpenChange={(next) => { if (!next) setHtml(null); }}
        size="editor"
        title={t("{label} source", { label: uiText(label) })}
        description={t("Edit the HTML for {label}.", { label: uiText(label) })}
        bodyClassName="flex flex-col overflow-hidden px-4 pb-4"
      >
        {html !== null ? (
          <SourceEditor html={html} disabled={disabled} onChange={onChange} />
        ) : null}
      </PageSheet>
    </>
  );
}

function SourceEditor({
  html,
  disabled,
  onChange,
}: {
  html: string;
  disabled?: boolean;
  onChange: (html: string) => void | string;
}) {
  const [draft, setDraft] = useState(html);

  return (
    <CodeEditor
      className="h-full min-h-0 flex-1"
      value={draft}
      onChange={(next) => {
        const corrected = onChange(next);
        setDraft(typeof corrected === 'string' ? corrected : next);
      }}
      mode={disabled ? 'readonly' : 'edit'}
      language="html"
      theme="vs-dark"
      height="100%"
      minHeight={0}
      lineNumbers
      wordWrap
    />
  );
}
