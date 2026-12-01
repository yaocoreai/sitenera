import { useEffect, useRef, useState } from "react";
import type { FieldValues } from "react-hook-form";
import { useFormContext } from "react-hook-form";
import { Code2 } from "lucide-react";

import { CodeEditor } from "@admin/common/editor/codemirror";
import {
  EditorExpandButton,
  EditorExpandHost,
} from "@admin/common/form/editor-expand-sheet";
import { useStoredFieldValue } from "@admin/common/form/form-value-subscription";
import type { FormControlComponentProps, FormValueFieldSchema } from "@admin/common/form/types";
import { Card, CardContent } from "@admin/common/ui/card";
import { FormControl, FormFieldBody, FormFieldHeader, FormFieldScope, FormItem, FormMessage } from "@admin/common/ui/form";
import { cn } from "@admin/common/utils/style";
import { t, msg } from "@admin/common/i18n";

export function CmsJsonControl<TValues extends FieldValues>({ fieldSchema, disabled = false }: FormControlComponentProps<TValues>) {
  const methods = useFormContext<TValues>();
  const schema = fieldSchema as FormValueFieldSchema<TValues>;
  const [stored, commit] = useStoredFieldValue(methods, schema.name);
  return (
    <FormFieldScope name={schema.name}>
      <JsonValueField
        value={stored}
        onChange={commit}
        onBlur={() => { void methods.trigger(schema.name); }}
        fieldSchema={schema}
        disabled={disabled}
      />
    </FormFieldScope>
  );
}

function JsonValueField<TValues extends FieldValues>({
  value,
  onChange,
  onBlur,
  fieldSchema,
  disabled,
}: Readonly<{
  value: unknown;
  onChange: (value: unknown, update?: { refresh: false }) => void;
  onBlur: () => void;
  fieldSchema: FormValueFieldSchema<TValues>;
  disabled: boolean;
}>) {
  const produced = useRef<unknown>(undefined);
  const [text, setText] = useState(() => stringify(value));
  const [error, setError] = useState<string>();
  const shown = useRef({ value, text, quiet: false });
  if (shown.current.value !== value) shown.current = { value, text: stringify(value), quiet: false };
  else if (!shown.current.quiet) shown.current.text = text;
  useEffect(() => {
    if (value === produced.current) return;
    setText(stringify(value));
  }, [value]);
  const commit = (next: string) => {
    const write = (parsed: unknown) => {
      produced.current = parsed;
      if (expanded) {
        shown.current = { value, text: next, quiet: false };
        setText(next);
        onChange(parsed);
        return;
      }
      shown.current = { value, text: next, quiet: true };
      onChange(parsed, { refresh: false });
    };
    if (!next.trim()) {
      setError(undefined);
      write(undefined);
      return;
    }
    try {
      write(JSON.parse(next) as unknown);
      setError(undefined);
    } catch {
      shown.current = { value, text: next, quiet: false };
      setText(next);
      setError(msg("Invalid JSON"));
    }
  };
  const height = typeof fieldSchema.props?.height === "number" ? fieldSchema.props.height : undefined;
  const minHeight = typeof fieldSchema.props?.minHeight === "number" ? fieldSchema.props.minHeight : 360;
  const [expanded, setExpanded] = useState(false);
  const label = fieldSchema.label ?? msg("JSON");
  const description = typeof fieldSchema.description === "string" ? fieldSchema.description : undefined;
  const editor = (fill: boolean) => (
    <Card className={cn("gap-0 overflow-hidden rounded-md py-0", fill && "flex h-full min-h-0 flex-1 flex-col")}>
      <div className="flex items-center justify-between border-b bg-muted/30 px-3 py-1.5">
        <div className="flex items-center gap-1.5 font-mono text-xs font-semibold tracking-wider text-muted-foreground">
          <Code2 className="size-3.5" />
          <span>{t("CODE")}</span>
        </div>
        <span className="font-mono text-xs text-muted-foreground">{t("json")}</span>
      </div>
      <CardContent className={cn("p-0", fill && "min-h-0 flex-1")}>
        <CodeEditor
          className={cn("rounded-t-none border-0", fill && "h-full")}
          value={shown.current.text}
          onChange={commit}
          onBlur={onBlur}
          mode={disabled ? "readonly" : "edit"}
          language="json"
          theme="vs-dark"
          height={fill ? "100%" : height}
          minHeight={fill ? 0 : minHeight}
          tabSize={2}
          lineNumbers
        />
      </CardContent>
    </Card>
  );
  return <FormItem>
    <FormFieldHeader
      label={label}
      required={fieldSchema.required}
      description={fieldSchema.description}
      trailing={
        <EditorExpandButton
          label={label}
          disabled={disabled}
          onClick={() => {
            if (shown.current.quiet) setText(shown.current.text);
            shown.current = { value, text: shown.current.text, quiet: false };
            setExpanded(true);
          }}
        />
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
      {error ? <p className="text-sm font-medium text-destructive">{t(error)}</p> : null}
      <FormMessage />
    </FormFieldBody>
  </FormItem>;
}

function stringify(value: unknown): string {
  if (value === undefined) return "";
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return "";
  }
}
