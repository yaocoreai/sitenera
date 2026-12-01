import { useState } from "react";
import { toast } from "sonner";

import { PageSheet } from "@admin/common/shell/page-sheet";
import { Button } from "@admin/common/ui/button";
import { StorageBrowser } from "./storage-browser";
import type { FileItem } from "../lib/files";
import { t } from "@admin/common/i18n";

interface FileSelectorSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  multiple?: boolean;
  onSelect: (files: FileItem[]) => void;
  createUploadTicket?: (file: File) => Promise<string>;
  resolveDeliveryPathPrefix?: (file: File) => string | undefined;
  deliveryPathConflict?: "error" | "random-suffix";
  allowManage?: boolean;
  mountKey?: string;
  visibility?: "all" | "public" | "private";
}

export function FileSelectorSheet({
  open,
  onOpenChange,
  multiple = false,
  onSelect,
  createUploadTicket,
  resolveDeliveryPathPrefix,
  deliveryPathConflict,
  allowManage = true,
  mountKey,
  visibility = "all",
}: FileSelectorSheetProps) {
  const [selectedFiles, setSelectedFiles] = useState<FileItem[]>([]);

  const handleConfirm = () => {
    if (!selectedFiles.length) {
      toast.error(t("Select at least one file"));
      return;
    }
    onSelect(selectedFiles);
    onOpenChange(false);
  };

  return (
    <PageSheet
      agentClose={{ blocked: () => selectedFiles.length ? "unsaved_form_draft" : undefined }}
      open={open}
      onOpenChange={(next) => {
        if (!next) setSelectedFiles([]);
        onOpenChange(next);
      }}
      size="browser"
      title={t("Select files")}
      description={t("Select the files to use.")}
      bodyClassName="flex flex-col"
      footer={
        <>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            {t("Cancel")}</Button>
          <Button
            type="button"
            onClick={handleConfirm}
            disabled={selectedFiles.length === 0}
          >
            {selectedFiles.length > 0
              ? t("Confirm selection ({count})", { count: selectedFiles.length })
              : t("Confirm selection")}
          </Button>
        </>
      }
    >
      {open ? (
        <StorageBrowser
          key={`${mountKey ?? "default"}:${visibility}`}
          mode="select"
          className="px-4"
          allowManage={allowManage}
          mountKey={mountKey}
          visibility={visibility}
          multiple={multiple}
          createUploadTicket={createUploadTicket}
          resolveDeliveryPathPrefix={resolveDeliveryPathPrefix}
          deliveryPathConflict={deliveryPathConflict}
          onSelectedFilesChange={setSelectedFiles}
        />
      ) : null}
    </PageSheet>
  );
}
