import { useCallback, useEffect, useState } from "react";
import type { FieldValues } from "react-hook-form";
import { Code2, Link2 } from "lucide-react";
import { LabelIconTooltip } from "@admin/common/form/label-icon-tooltip";
import type { FormFieldSchema } from "@admin/common/form/types";
import { CodeEditor } from "@admin/common/editor/codemirror";
import { PageSheet } from "@admin/common/shell/page-sheet";
import { Button } from "@admin/common/ui/button";
import { Card, CardContent } from "@admin/common/ui/card";
import { cn } from "@admin/common/utils/style";
import { settingBindingLabel } from "../data/setting-bindings";
import { uiPath } from "../data/setting-text";
import type { SettingField } from "../data/settings";
import { SettingBindEditorActions } from "./editor-setting-bind-actions";
import { useSettingBindValidation } from "./use-setting-bind-validation";
import { t, useUiText, msg } from "@admin/common/i18n";

const bindingPlaceholder = "{{ site.fields.title | default: setting.value }}";

export function useSettingBindFieldAction({
  fields,
  bindings,
  onChange,
  siteId,
}: {
  fields: readonly SettingField[];
  bindings: Readonly<Record<string, string>>;
  onChange: (bindings: Record<string, string>) => void;
  siteId?: string;
}) {
  const uiText = useUiText();
  const [request, setRequest] = useState<{ path: string; label: string; expression?: string } | null>(null);
  const renderFieldAction = useCallback((fieldSchema: FormFieldSchema<FieldValues>) => {
    if (fieldSchema.type === "cms-theme-field") return null;
    if (!("name" in fieldSchema) || typeof fieldSchema.name !== "string") return null;
    const targetLabel = settingBindingLabel(fields, fieldSchema.name);
    if (!targetLabel) return null;
    const expression = bindings[fieldSchema.name];
    const name = uiPath(uiText, targetLabel);
    const label = expression ? t("Edit binding for {label}", { label: name }) : t("Bind {label}", { label: name });
    return (
      <LabelIconTooltip key={fieldSchema.name} label={expression ? t("Bound: {expression}", { expression: expression }) : label}>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          aria-label={label}
          aria-pressed={Boolean(expression)}
          className={cn(
            expression
              ? "bg-primary/15 text-primary hover:bg-primary/25"
              : "text-muted-foreground/40 hover:bg-muted hover:text-muted-foreground",
          )}
          onClick={() => setRequest({ path: fieldSchema.name, label: targetLabel, expression })}
        >
          <Link2 />
        </Button>
      </LabelIconTooltip>
    );
  }, [bindings, fields, uiText]);

  const sheet = (
    <SettingBindSheet
      request={request}
      siteId={siteId}
      onOpenChange={(open) => {
        if (!open) setRequest(null);
      }}
      onSave={(expression) => {
        if (!request) return;
        const next = { ...bindings };
        if (expression) next[request.path] = expression;
        else delete next[request.path];
        onChange(next);
        setRequest(null);
      }}
    />
  );

  return { renderFieldAction, sheet };
}

function SettingBindSheet({
  request,
  siteId,
  onOpenChange,
  onSave,
}: {
  request: { path: string; label: string; expression?: string } | null;
  siteId?: string;
  onOpenChange: (open: boolean) => void;
  onSave: (expression: string | undefined) => void;
}) {
  const uiText = useUiText();
  const open = request !== null;
  const [text, setText] = useState(request?.expression ?? "");
  useEffect(() => {
    if (!open) return;
    setText(request?.expression ?? "");
  }, [open, request]);

  const trimmed = text.trim();
  const validation = useSettingBindValidation(trimmed, open);
  const canSave = trimmed ? validation.valid : Boolean(request?.expression);

  return (
    <PageSheet
      agentClose={{ blocked: () => text.trim() !== (request?.expression ?? "").trim() ? "unsaved_form_draft" : undefined }}
      open={open}
      onOpenChange={onOpenChange}
      size="editor"
      title={request ? t("Bind {label}", { label: uiPath(uiText, request.label) }) : msg("Bind setting")}
      description={t("One template expression, parsed the same way as SEO templates and manifests. setting.value is this field's stored value.")}
      bodyClassName="flex min-h-0 flex-col overflow-hidden px-4 pb-4"
      footer={
        <>
          {request?.expression ? (
            <Button type="button" variant="destructive" onClick={() => onSave(undefined)}>
              {t("Remove binding")}</Button>
          ) : null}
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            {t("Cancel")}</Button>
          <Button type="button" disabled={!canSave} onClick={() => onSave(trimmed || undefined)}>
            {t("Save")}</Button>
        </>
      }
    >
      <Card className="flex min-h-0 flex-1 flex-col gap-0 overflow-hidden rounded-md py-0">
        <div className="flex items-center justify-between border-b bg-muted/30 px-3 py-1.5">
          <div className="flex items-center gap-1.5 font-mono text-xs font-semibold tracking-wider text-muted-foreground">
            <Code2 className="size-3.5" />
            <span>{t("CODE")}</span>
          </div>
          <div className="flex items-center gap-2">
            <SettingBindEditorActions siteId={siteId} onInsert={setText} />
            <span className="font-mono text-xs text-muted-foreground">{t("template")}</span>
          </div>
        </div>
        <CardContent className="min-h-0 flex-1 p-0">
          <CodeEditor
            className="h-full rounded-t-none border-0"
            value={text}
            onChange={setText}
            language="plaintext"
            theme="vs-dark"
            height="100%"
            minHeight={0}
            placeholder={bindingPlaceholder}
            tabSize={2}
            wordWrap
          />
        </CardContent>
      </Card>
      {validation.error ? <p className="pt-2 text-xs text-destructive">{t(validation.error)}</p> : null}
      {validation.failed ? <div className="flex items-center gap-2 pt-2"><p className="text-xs text-destructive">{t("Could not validate the binding.")}</p><Button type="button" size="sm" variant="outline" onClick={() => void validation.retry()}>{t("Retry")}</Button></div> : null}
    </PageSheet>
  );
}
