import { useId, useState } from "react";
import { Copy, Pencil } from "lucide-react";
import { toast } from "sonner";
import { useFormContext, type FieldValues } from "react-hook-form";
import { PageDialog } from "@admin/common/shell/page-dialog";
import { useConfirm } from "@admin/common/ui/confirm-provider";
import { Button } from "@admin/common/ui/button";
import { Input } from "@admin/common/ui/input";
import { FormFieldBody, FormFieldHeader, FormField, FormItem, FormMessage } from "@admin/common/ui/form";
import { Cascader } from "@admin/common/form/cascader";
import { buildTemplateFamilyOptions, type TemplateSelectOption } from "../../modules/lib/template-options";
import type { TemplateSeed } from "../data/settings";
import type { FormControlComponentProps } from "@admin/common/form/types";
import { t } from "@admin/common/i18n";

type TemplateSelection = Pick<TemplateSelectOption, "id" | "key">;

export type TemplateSelectFieldProps = {
  options: readonly TemplateSelectOption[];
  seeds: readonly TemplateSeed[];
  onValueChange?: (templateId: string) => void;
  onEditLabel?: (template: TemplateSelectOption, label: string) => Promise<void>;
  onCopy?: (template: TemplateSelectOption, label: string) => Promise<TemplateSelection>;
  onDelete?: (template: TemplateSelectOption) => Promise<void>;
};

function TemplateSelectControl({
  options,
  seeds,
  value,
  disabled = false,
  label = "Template",
  onSelect,
  onEditLabel,
  onCopy,
  onDelete,
}: Omit<TemplateSelectFieldProps, "onValueChange"> & {
  value: string;
  onSelect: (template: TemplateSelection) => void;
  disabled?: boolean;
  label?: string;
}) {
  const confirm = useConfirm();
  const formId = useId();
  const selected = options.find((option) => option.key === value);
  const family = seeds.find((seed) => seed.instanceKey === selected?.baseKey);
  const [mode, setMode] = useState<"edit" | "copy">("edit");
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [initialLabel, setInitialLabel] = useState("");
  const [saving, setSaving] = useState(false);
  const nextLabel = draft.trim();
  const ready = Boolean(family && nextLabel && nextLabel.length <= 128);
  const title = mode === "edit" ? t("Edit template label") : t("Copy template");

  function openDialog(next: typeof mode) {
    if (!selected || !family) return;
    const name = next === "edit" ? selected.name
      : t("{name} Copy", { name: family.label }).slice(0, 128);
    setDraft(name);
    setInitialLabel(name);
    setMode(next);
    setOpen(true);
  }

  function closeDialog() {
    if (!saving) setOpen(false);
  }

  async function submit() {
    if (!selected || !family || saving || !ready) return;
    setSaving(true);
    try {
      if (mode === "edit" && onEditLabel) {
        await onEditLabel(selected, nextLabel);
        toast.success(t("Template label updated"));
      } else if (mode === "copy" && onCopy) {
        onSelect(await onCopy(selected, nextLabel));
        toast.success(t("Template copied"));
      }
      setOpen(false);
    } catch (reason) {
      toast.error(reason instanceof Error ? t(reason.message)
        : mode === "edit" ? t("Unable to update the template label") : t("Unable to copy the template"));
    } finally {
      setSaving(false);
    }
  }

  async function deleteOption(key: string) {
    const template = options.find((option) => option.key === key);
    if (!template || !onDelete || template.key === template.baseKey || saving) return;
    const accepted = await confirm({
      title: t("Delete template?"),
      description: t("This template will be deleted permanently. Templates used by pages or as module defaults cannot be deleted."),
      confirmText: "Delete",
      variant: "destructive",
    });
    if (!accepted) return;
    setSaving(true);
    try {
      await onDelete(template);
      if (selected?.id === template.id) {
        const baseTemplate = options.find((option) => option.key === template.baseKey);
        if (baseTemplate) onSelect(baseTemplate);
      }
      toast.success(t("Template deleted"));
    } catch (reason) {
      toast.error(reason instanceof Error ? t(reason.message) : t("Unable to delete the template"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <Cascader
            clearable={false}
            disabled={disabled || saving || options.length === 0}
            label={label}
            onChange={(next) => {
              const template = options.find((option) => option.key === next);
              if (template) onSelect(template);
            }}
            canDeleteOption={(key) => options.some((option) => option.key === key && option.key !== option.baseKey)}
            options={buildTemplateFamilyOptions(options, seeds)}
            onDeleteOption={onDelete ? (key) => void deleteOption(key) : undefined}
            placeholder={t("Select template")}
            value={value}
          />
        </div>
        <Button aria-label={t("Edit template label")} title={t("Edit template label")} disabled={!onEditLabel || !selected || selected.key === selected.baseKey || disabled || saving} onClick={() => openDialog("edit")} size="icon-sm" type="button" variant="outline">
          <Pencil />
        </Button>
        <Button aria-label={t("Copy template")} title={t("Copy template")} disabled={!onCopy || !family || disabled || saving} onClick={() => openDialog("copy")} size="icon-sm" type="button" variant="outline">
          <Copy />
        </Button>
      </div>
      <PageDialog
        agentClose={{ blocked: () => saving ? "form_busy"
          : nextLabel !== initialLabel.trim() ? "unsaved_form_draft" : undefined }}
        description={family ? <span>{family.label}</span> : undefined}
        footer={
          <>
            <Button disabled={saving} onClick={closeDialog} type="button" variant="outline">{t("Cancel")}</Button>
            <Button disabled={saving || !ready} form={formId} type="submit">
              {saving ? t("Saving...") : mode === "edit" ? t("Save label") : t("Copy template")}
            </Button>
          </>
        }
        onOpenChange={(next) => { if (!next) closeDialog(); }}
        open={open}
        title={title}
      >
        <form className="grid gap-2" id={formId} onSubmit={(event) => { event.preventDefault(); void submit(); }}>
          <Input aria-label={t("Label")} maxLength={128} onChange={(event) => setDraft(event.target.value)} value={draft} />
          {mode === "edit" && selected ? (
            <p className="font-mono text-xs text-muted-foreground">{selected.key}</p>
          ) : null}
        </form>
      </PageDialog>
    </>
  );
}

export function TemplateSelectField<TValues extends FieldValues>({ fieldSchema, disabled }: FormControlComponentProps<TValues>) {
  const props = fieldSchema.props as TemplateSelectFieldProps | undefined;
  const name: string | undefined = "name" in fieldSchema && typeof fieldSchema.name === "string" ? fieldSchema.name : undefined;
  const form = useFormContext();
  if (!props || !name) return null;
  const label = fieldSchema.label || "Template";
  return (
    <FormField
      control={form.control}
      name={name}
      render={({ field }) => (
        <FormItem>
          <FormFieldHeader label={label} required={fieldSchema.required} description={fieldSchema.description} />
          <FormFieldBody>
            <TemplateSelectControl
              disabled={disabled || fieldSchema.disabled}
              label={label}
              onCopy={props.onCopy}
              onDelete={props.onDelete}
              onEditLabel={props.onEditLabel}
              onSelect={({ id, key }) => {
                form.setValue(name, key, { shouldDirty: true, shouldValidate: true });
                props.onValueChange?.(id);
              }}
              options={props.options}
              seeds={props.seeds}
              value={typeof field.value === "string" ? field.value : ""}
            />
            <FormMessage />
          </FormFieldBody>
        </FormItem>
      )}
    />
  );
}
