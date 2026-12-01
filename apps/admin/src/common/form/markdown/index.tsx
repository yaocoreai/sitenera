import { useState } from 'react';
import { useFormContext, type FieldValues } from 'react-hook-form';
import { MarkdownSyntaxButton } from '@admin/common/editor/markdown/markdown-syntax-sheet';
import { MarkdownEditor } from '@admin/common/editor/markdown/markdown-editor';
import { getBooleanProp, getNumberProp, getStringProp } from '@admin/common/form/form-control-utils';
import { useStoredFieldValue } from '@admin/common/form/form-value-subscription';
import { EditorExpandButton, EditorExpandHost } from '@admin/common/form/editor-expand-sheet';
import type { FormControlComponentProps, FormValueFieldSchema } from '@admin/common/form/types';
import { FormFieldBody, FormFieldHeader, FormFieldScope, FormItem, FormMessage } from '@admin/common/ui/form';
import { t } from '@admin/common/i18n';

export default function FormMarkdownControl<TValues extends FieldValues>({ fieldSchema, disabled = false }: FormControlComponentProps<TValues>) {
  const methods = useFormContext<TValues>();
  const [expanded, setExpanded] = useState(false);
  const schema = fieldSchema as FormValueFieldSchema<TValues>;
  const [value, commit] = useStoredFieldValue(methods, schema.name);
  const label = schema.label ?? 'Markdown';
  const expandable = getBooleanProp(schema.props, 'expandable') !== false;
  const text = typeof value === 'string' ? value : '';
  const editor = <MarkdownEditor value={text} onChange={commit} onBlur={() => { void methods.trigger(schema.name); }} readOnly={disabled || getBooleanProp(schema.props, 'readOnly')} minHeight={getNumberProp(schema.props, 'minHeight')} placeholder={schema.placeholder ? t(schema.placeholder) : undefined} previewBaseUrl={getStringProp(schema.props, 'previewBaseUrl')} />;
  return (
    <FormFieldScope name={schema.name}>
      <FormItem>
        <FormFieldHeader label={label} required={schema.required} description={schema.description} trailing={<><MarkdownSyntaxButton />{expandable ? <EditorExpandButton label={label} onClick={() => setExpanded(true)} /> : null}</>} />
        <FormFieldBody>{expandable ? <EditorExpandHost open={expanded} onOpenChange={setExpanded} label={label} sheet={editor}>{editor}</EditorExpandHost> : editor}<FormMessage /></FormFieldBody>
      </FormItem>
    </FormFieldScope>
  );
}
