import { useEffect, useState } from "react";
import { useFormContext, type FieldValues } from "react-hook-form";
import { CodeEditor } from "@admin/common/editor/codemirror";
import { useStoredFieldValue } from "@admin/common/form/form-value-subscription";
import type { FormControlComponentProps, FormValueFieldSchema } from "@admin/common/form/types";
import { t } from "@admin/common/i18n";
import { Button } from "@admin/common/ui/button";
import { FormControl, FormFieldBody, FormFieldHeader, FormFieldScope, FormItem, FormMessage } from "@admin/common/ui/form";
import { useCmsFormSiteId } from "../../form/resource-context";
import { FieldExpressionEditorActions } from "./editor-setting-bind-actions";
import { useSettingBindValidation } from "./use-setting-bind-validation";

export const themeSettingFormControls = { "cms-theme-field": EditorFieldControl };

function EditorFieldControl({ fieldSchema, disabled }: FormControlComponentProps) {
  const schema = fieldSchema as FormValueFieldSchema<FieldValues>;
  const moduleKeys = Array.isArray(schema.props?.modules) ? schema.props.modules as readonly string[] : [];
  const placeholder = moduleKeys.length > 1 ? `{{ ${moduleKeys[0]}.entry.fields.title }}` : "{{ entry.fields.title }}";
  const siteId = useCmsFormSiteId();
  const form = useFormContext();
  const [value, commit] = useStoredFieldValue(form, schema.name);
  const expression = typeof value === "string" ? value : "";
  const [text, setText] = useState(expression);
  useEffect(() => setText(expression), [expression]);
  const next = text.trim();
  const changed = next !== expression.trim();
  const validation = useSettingBindValidation(next, !disabled && changed);

  return (
    <FormFieldScope name={schema.name}>
      <FormItem>
        <FormFieldHeader
          label={schema.label}
          description={schema.description}
          required={schema.required}
          trailing={!disabled && moduleKeys.length > 0 ? <FieldExpressionEditorActions siteId={siteId} moduleKeys={moduleKeys} onInsert={setText} /> : undefined}
        />
        <FormFieldBody>
          <FormControl>
            <CodeEditor
              value={text}
              onChange={setText}
              mode={disabled ? "readonly" : "edit"}
              language="plaintext"
              theme="vs-dark"
              minHeight={64}
              placeholder={placeholder}
              lineNumbers={false}
              wordWrap
            />
          </FormControl>
          {validation.error ? <p role="alert" className="text-xs text-destructive">{t(validation.error)}</p> : null}
          {validation.failed ? (
            <div className="flex items-center gap-2">
              <p role="alert" className="text-xs text-destructive">{t("Could not validate the binding.")}</p>
              <Button type="button" size="xs" variant="outline" onClick={() => void validation.retry()}>{t("Retry")}</Button>
            </div>
          ) : null}
          {!disabled && changed ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              className="justify-self-end"
              disabled={Boolean(next) && !validation.valid}
              onClick={() => {
                setText(next);
                commit(next);
              }}
            >
              {t("Apply")}
            </Button>
          ) : null}
          <FormMessage />
        </FormFieldBody>
      </FormItem>
    </FormFieldScope>
  );
}
