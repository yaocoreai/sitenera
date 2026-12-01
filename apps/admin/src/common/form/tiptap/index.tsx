import { useState } from 'react';
import type { FieldValues } from 'react-hook-form';
import { useFormContext } from 'react-hook-form';

import { TiptapEditor } from '@admin/common/editor/tiptap';
import { getNumberProp } from '@admin/common/form/form-control-utils';
import { useStoredFieldValue } from '@admin/common/form/form-value-subscription';
import { useStorageFileSelect } from '@admin/common/form/storage-file-select';
import {
  EditorExpandButton,
  EditorExpandHost,
} from '@admin/common/form/editor-expand-sheet';
import { EditorSourceButton } from '@admin/common/form/editor-source-sheet';
import type { FormControlComponentProps, FormValueFieldSchema } from '@admin/common/form/types';
import { t } from '@admin/common/i18n';
import {
  FormControl,
  FormFieldBody,
  FormFieldHeader,
  FormFieldScope,
  FormItem,
  FormMessage,
} from '@admin/common/ui/form';
import { msg } from "@admin/common/i18n";

export default function FormTiptapControl<TValues extends FieldValues>({
  fieldSchema,
  disabled = false,
}: FormControlComponentProps<TValues>) {
  const methods = useFormContext<TValues>();
  const boundFieldSchema = fieldSchema as FormValueFieldSchema<TValues>;
  const [expanded, setExpanded] = useState(false);
  const storageFiles = useStorageFileSelect();
  const [value, commit] = useStoredFieldValue(methods, boundFieldSchema.name);
  const label = fieldSchema.label ?? msg('HTML');
  const description = typeof fieldSchema.description === 'string' ? fieldSchema.description : undefined;
  const html = typeof value === 'string' ? value : '';
  const editor = (fill: boolean) => (
    <TiptapEditor
      value={html}
      onChange={commit}
      onBlur={() => { void methods.trigger(boundFieldSchema.name); }}
      disabled={disabled}
      fill={fill}
      height={fill ? undefined : getNumberProp(fieldSchema.props, 'height') ?? undefined}
      placeholder={fieldSchema.placeholder ? t(fieldSchema.placeholder) : undefined}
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
                getHtml={() => html}
                onChange={commit}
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
