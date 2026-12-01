import { useState } from 'react';
import type { FieldValues } from 'react-hook-form';
import { useFormContext } from 'react-hook-form';

import { getNumberProp } from '@admin/common/form/form-control-utils';
import { useStoredFieldValue } from '@admin/common/form/form-value-subscription';
import {
  EditorExpandButton,
  EditorExpandHost,
} from '@admin/common/form/editor-expand-sheet';
import { EditorSourceButton } from '@admin/common/form/editor-source-sheet';
import { useStorageFileSelect } from '@admin/common/form/storage-file-select';
import type { FormControlComponentProps, FormValueFieldSchema } from '@admin/common/form/types';
import { acceptRichTextChanges, htmlToRichText, RichTextEditor, richTextToHtml, type RichTextNode } from '@admin/common/editor/rich-text';
import {
  FormControl,
  FormFieldBody,
  FormFieldHeader,
  FormFieldScope,
  FormItem,
  FormMessage,
} from '@admin/common/ui/form';
import { msg } from "@admin/common/i18n";

export default function FormRichTextControl<TValues extends FieldValues>({
  fieldSchema,
  disabled = false,
}: FormControlComponentProps<TValues>) {
  const methods = useFormContext<TValues>();
  const boundFieldSchema = fieldSchema as FormValueFieldSchema<TValues>;
  const props = fieldSchema.props;
  const [expanded, setExpanded] = useState(false);
  const storageFiles = useStorageFileSelect();
  const [value, commit] = useStoredFieldValue(methods, boundFieldSchema.name);
  const onChange = (next: readonly RichTextNode[]) => {
    commit(next);
  };
  const nodes = Array.isArray(value) ? value as RichTextNode[] : [];
  const label = fieldSchema.label ?? msg('Rich text');
  const description = typeof fieldSchema.description === 'string' ? fieldSchema.description : undefined;
  const height = getNumberProp(props, 'height') ?? getNumberProp(props, 'minHeight') ?? undefined;
  const editor = (fill: boolean) => (
    <RichTextEditor
      value={nodes}
      onChange={onChange}
      onBlur={() => { void methods.trigger(boundFieldSchema.name); }}
      disabled={disabled}
      fill={fill}
      height={fill ? undefined : height}
      selectFile={storageFiles.selectFile}
    />
  );

  return (
    <FormFieldScope name={boundFieldSchema.name}>
      <FormItem>
        <FormFieldHeader
          label={label}
          required={fieldSchema.required}
          description={fieldSchema.description}
          trailing={
            <div className="flex items-center gap-1.5">
              <EditorSourceButton
                label={label}
                disabled={disabled}
                getHtml={() => richTextToHtml(nodes)}
                onChange={(html) => {
                  try {
                    const parsed = htmlToRichText(html);
                    const accepted = acceptRichTextChanges(nodes, parsed);
                    onChange(accepted);
                    return JSON.stringify(parsed) === JSON.stringify(accepted) ? undefined : richTextToHtml(accepted);
                  } catch {
                    return richTextToHtml(nodes);
                  }
                }}
              />
              <EditorExpandButton
                label={label}
                disabled={disabled}
                onClick={() => setExpanded(true)}
              />
            </div>
          }
        />
        <FormFieldBody>
          <FormControl>
            <EditorExpandHost
              open={expanded}
              onOpenChange={setExpanded}
              label={label}
              description={description}
              sheet={editor(true)}
            >
              {editor(false)}
            </EditorExpandHost>
          </FormControl>
          <FormMessage />
          {storageFiles.sheet}
        </FormFieldBody>
      </FormItem>
    </FormFieldScope>
  );
}
