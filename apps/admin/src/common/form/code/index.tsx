import { Code2 } from 'lucide-react';
import { useRef, useState } from 'react';
import type { FieldValues } from 'react-hook-form';
import { useFormContext } from 'react-hook-form';

import {
  getBooleanProp,
  getNumberProp,
  getStringProp,
} from '@admin/common/form/form-control-utils';
import { CodeEditor } from '@admin/common/editor/codemirror';
import { useStoredFieldValue } from '@admin/common/form/form-value-subscription';
import {
  EditorExpandButton,
  EditorExpandHost,
} from '@admin/common/form/editor-expand-sheet';
import type { FormControlComponentProps, FormValueFieldSchema } from '@admin/common/form/types';
import { Card, CardContent } from '@admin/common/ui/card';
import {
  FormControl,
  FormFieldBody,
  FormFieldHeader,
  FormFieldScope,
  FormItem,
  FormMessage,
} from '@admin/common/ui/form';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@admin/common/ui/select';
import { cn } from '@admin/common/utils/style';
import { t } from '@admin/common/i18n';
import { msg } from "@admin/common/i18n";

import { readCodeLanguages } from "./agent-codec";

type StructuredCodeValue = { language: string; content: string };

function readStructuredValue(value: unknown, languages: readonly string[]): StructuredCodeValue {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const candidate = value as Partial<StructuredCodeValue>;
    if (typeof candidate.content === 'string' && typeof candidate.language === 'string' && languages.includes(candidate.language)) {
      return { language: candidate.language, content: candidate.content };
    }
  }
  return { language: languages[0] ?? 'plaintext', content: '' };
}

function getEditorMode(props: Record<string, unknown> | undefined, disabled: boolean) {
  if (disabled || getBooleanProp(props, 'readOnly') === true) {
    return 'readonly';
  }

  const mode = getStringProp(props, 'mode');
  return mode === 'readonly' ? 'readonly' : 'edit';
}

export default function FormCodeControl<TValues extends FieldValues>({
  fieldSchema,
  disabled = false,
}: FormControlComponentProps<TValues>) {
  const methods = useFormContext<TValues>();
  const boundFieldSchema = fieldSchema as FormValueFieldSchema<TValues>;
  const props = fieldSchema.props;
  const mode = getEditorMode(props, disabled);
  const expandable = getBooleanProp(props, 'expandable') !== false;
  const [expanded, setExpanded] = useState(false);
  const [value, commit] = useStoredFieldValue(methods, boundFieldSchema.name);
  const structured = getBooleanProp(props, 'structured') === true;
  const languages = readCodeLanguages(props);
  const structuredValue = readStructuredValue(value, languages);
  const language = structured ? structuredValue.language : getStringProp(props, 'language') ?? 'plaintext';
  const content = structured ? structuredValue.content : typeof value === 'string' ? value : '';
  const shown = useRef({ value, text: content, quiet: false });
  if (shown.current.value !== value) shown.current = { value, text: content, quiet: false };
  else if (!shown.current.quiet) shown.current.text = content;
  const writeContent = (nextValue: string) => {
    const next = structured ? { language, content: nextValue } : nextValue;
    if (expanded) {
      commit(next);
      return;
    }
    shown.current = { value, text: nextValue, quiet: true };
    commit(next, { refresh: false });
  };
  const showLanguageSelect = structured && languages.length > 1;
  const label = fieldSchema.label ?? msg("Code");
  const description = typeof fieldSchema.description === "string" ? fieldSchema.description : undefined;
  const editor = (fill: boolean) => (
    <Card className={cn('gap-0 overflow-hidden rounded-md py-0', fill && 'flex h-full min-h-0 flex-1 flex-col')}>
      <div className='flex items-center justify-between border-b bg-muted/30 px-3 py-1.5'>
        <div className='flex items-center gap-1.5 font-mono text-xs font-semibold tracking-wider text-muted-foreground'>
          <Code2 className='size-3.5' />
          <span>Code</span>
        </div>
        {showLanguageSelect ? (
          <Select
            value={language}
            onValueChange={(nextLanguage) => {
              shown.current = { value, text: shown.current.text, quiet: false };
              commit({ language: nextLanguage, content: shown.current.text });
            }}
            disabled={disabled}
          >
            <SelectTrigger size='sm' className='h-7 w-32 bg-background text-xs'>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {languages.map((item) => (
                <SelectItem key={item} value={item} className='text-xs'>
                  {item}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : (
          <span className='font-mono text-xs text-muted-foreground'>{language}</span>
        )}
      </div>
      <CardContent className={cn('p-0', fill && 'min-h-0 flex-1')}>
        <CodeEditor
          className={cn('rounded-t-none border-0', fill && 'h-full')}
          value={shown.current.text}
          onChange={writeContent}
          onBlur={() => { void methods.trigger(boundFieldSchema.name); }}
          mode={mode}
          language={language}
          theme={getStringProp(props, 'theme') ?? 'vs-dark'}
          height={fill ? '100%' : getNumberProp(props, 'height')}
          minHeight={fill ? 0 : getNumberProp(props, 'minHeight') ?? 360}
          placeholder={fieldSchema.placeholder ? t(fieldSchema.placeholder) : undefined}
          tabSize={getNumberProp(props, 'tabSize') ?? 2}
          lineNumbers={getBooleanProp(props, 'lineNumbers') ?? true}
          wordWrap={getBooleanProp(props, 'wordWrap') ?? false}
        />
      </CardContent>
    </Card>
  );

  return (
    <FormFieldScope name={boundFieldSchema.name}>
      <FormItem>
        <FormFieldHeader
          label={label}
          required={fieldSchema.required}
          description={fieldSchema.description}
          trailing={
            expandable ? (
              <EditorExpandButton
                label={label}
                disabled={disabled}
                onClick={() => {
                  if (shown.current.quiet) {
                    const next = structured ? { language, content: shown.current.text } : shown.current.text;
                    shown.current = { value: next, text: shown.current.text, quiet: false };
                    commit(next);
                  }
                  setExpanded(true);
                }}
              />
            ) : null
          }
        />
        <FormFieldBody>
          <FormControl>
            {expandable ? (
              <EditorExpandHost
                open={expanded}
                onOpenChange={setExpanded}
                label={label}
                description={description}
                sheet={editor(true)}
              >
                {editor(false)}
              </EditorExpandHost>
            ) : (
              editor(false)
            )}
          </FormControl>
          <FormMessage />
        </FormFieldBody>
      </FormItem>
    </FormFieldScope>
  );
}
