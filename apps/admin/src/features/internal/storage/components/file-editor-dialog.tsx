import { useId } from "react";
import { z } from "zod";

import { AppForm } from "@admin/common/form/form";
import type { FormFieldSchema } from "@admin/common/form/types";
import { PageDialog } from "@admin/common/shell/page-dialog";
import { Button } from "@admin/common/ui/button";
import { Spinner } from "@admin/common/ui/spinner";
import { t, msg } from "@admin/common/i18n";

const seoDeliveryPathPattern =
  /^(?:[a-z0-9][a-z0-9.-]*)(?:\/[a-z0-9][a-z0-9.-]*)*$/;

const fileSchema = z.object({
  deliveryPath: z
    .string()
    .trim()
    .toLowerCase()
    .min(1, msg("Enter a delivery path"))
    .regex(
      seoDeliveryPathPattern,
      msg("Use only lowercase letters, numbers, /, -, and ."),
    ),
  visibility: z.enum(["public", "private"]),
});

export type FileEditorFormValues = z.infer<typeof fileSchema>;

interface FileEditorDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  defaultValues: FileEditorFormValues;
  isPending: boolean;
  onSubmit: (values: FileEditorFormValues) => void;
}

export function FileEditorDialog({
  open,
  onOpenChange,
  defaultValues,
  isPending,
  onSubmit,
}: FileEditorDialogProps) {
  const formId = useId();
  const fields: FormFieldSchema<FileEditorFormValues>[] = [
    {
      name: "visibility",
      label: "Visibility",
      type: "select",
      required: true,
      options: [
        { label: msg("Public"), value: "public" },
        { label: msg("Private"), value: "private" },
      ],
    },
    {
      name: "deliveryPath",
      label: "Delivery path",
      type: "textarea",
      required: true,
      placeholder: msg("For example: images/hero-banner.png"),
      description:
        msg("Use lowercase letters, numbers, /, -, and . for the public access path."),
    },
  ];

  return (
    <PageDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t("Edit file")}
      description={t("Change the delivery path and visibility.")}
      footer={
        <>
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={isPending}
          >
            {t("Cancel")}</Button>
          <Button type="submit" form={formId} disabled={isPending}>
            {isPending ? <Spinner /> : null}
            {isPending ? t("Saving...") : t("Save changes")}
          </Button>
        </>
      }
    >
      <AppForm<FileEditorFormValues>
        id={formId}
        schema={fileSchema}
        defaultValues={defaultValues}
        fields={fields}
        disabled={isPending}
        onSubmit={onSubmit}
        layout={{ columns: 1 }}
        className="max-w-none gap-0"
        fieldsClassName="gap-4"
      />
    </PageDialog>
  );
}
