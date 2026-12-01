import { useId } from "react";
import { z } from "zod";

import { AppForm } from "@admin/common/form/form";
import type { FormFieldSchema } from "@admin/common/form/types";
import { PageDialog } from "@admin/common/shell/page-dialog";
import { Button } from "@admin/common/ui/button";
import { Spinner } from "@admin/common/ui/spinner";
import { t, msg } from "@admin/common/i18n";

const folderSchema = z.object({
  name: z.string().trim().min(1, msg("Enter a folder name")),
});

type FolderFormValues = z.infer<typeof folderSchema>;

interface FolderEditorDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mode: "create" | "edit";
  defaultValues: FolderFormValues;
  targetPath?: string | null;
  parentPath?: string | null;
  isPending: boolean;
  onSubmit: (values: FolderFormValues) => void;
}

export function FolderEditorDialog({
  open,
  onOpenChange,
  mode,
  defaultValues,
  targetPath,
  parentPath,
  isPending,
  onSubmit,
}: FolderEditorDialogProps) {
  const formId = useId();
  const submitLabel = mode === "edit" ? "Save changes" : "Create folder";
  const pendingLabel = mode === "edit" ? "Saving..." : msg("Creating...");
  const fields: FormFieldSchema<FolderFormValues>[] = [
    {
      name: "name",
      label: "",
      type: "input",
      required: true,
      placeholder: msg("For example: Site assets"),
    },
  ];

  return (
    <PageDialog
      open={open}
      onOpenChange={onOpenChange}
      title={mode === "edit" ? t("Edit folder") : t("Create folder")}
      description={
        mode === "edit"
          ? t("Only the folder name can be changed. Current path: {path}", { path: targetPath ?? "-" })
          : parentPath
            ? t("A new folder will be created under {parentPath}.", { parentPath: parentPath })
            : t("A new folder will be created at the root.")
      }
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
            {isPending ? pendingLabel : submitLabel}
          </Button>
        </>
      }
    >
      <AppForm<FolderFormValues>
        id={formId}
        schema={folderSchema}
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
