import { lazy, Suspense, useState } from "react";

import type { TiptapEditorFile } from "@admin/common/editor/tiptap";
import type { StorageFileSelect } from "@admin/common/form/storage-file-select";
import { t } from "@admin/common/i18n";

const FileSelectorSheet = lazy(() =>
  import("../components/file-selector-sheet").then((module) => ({ default: module.FileSelectorSheet })),
);

type SelectableFile = {
  originalName: string;
  assetType: string;
  mimeType: string;
  url?: string | null;
};

type PendingFile = {
  type: TiptapEditorFile["type"];
  resolve: (file: TiptapEditorFile | null) => void;
};

const editorFileMatches = {
  image: (file: SelectableFile) => file.assetType === "image" || file.mimeType.toLowerCase().startsWith("image/"),
  media: (file: SelectableFile) => file.assetType === "video" || file.mimeType.toLowerCase().startsWith("video/"),
  audio: (file: SelectableFile) => file.assetType === "audio" || file.mimeType.toLowerCase().startsWith("audio/"),
  file: () => true,
} satisfies Record<TiptapEditorFile["type"], (file: SelectableFile) => boolean>;

function fileMatches(type: string, file: SelectableFile) {
  const matcher = Object.hasOwn(editorFileMatches, type) ? editorFileMatches[type as TiptapEditorFile["type"]] : editorFileMatches.file;
  return matcher(file);
}

export function useManagedStorageFileSelect(): StorageFileSelect {
  const [pendingFile, setPendingFile] = useState<PendingFile>();
  const selectFile = (type: TiptapEditorFile["type"]) =>
    new Promise<TiptapEditorFile | null>((resolve) => setPendingFile({ type, resolve }));
  const sheet = pendingFile ? (
    <Suspense fallback={null}>
      <FileSelectorSheet
        open
        visibility="public"
        onOpenChange={(open) => {
          if (open) return;
          pendingFile.resolve(null);
          setPendingFile(undefined);
        }}
        onSelect={(files) => {
          const file = files[0];
          const url = file?.url;
          if (!file || !url || !fileMatches(pendingFile.type, file)) {
            void import("sonner").then(({ toast }) => {
              toast.error(file && !url ? t("Select a public file") : t("Select a matching file"));
            });
            pendingFile.resolve(null);
            setPendingFile(undefined);
            return;
          }
          pendingFile.resolve({
            name: file.originalName,
            type: pendingFile.type,
            url,
          });
          setPendingFile(undefined);
        }}
      />
    </Suspense>
  ) : null;
  return { selectFile, sheet };
}
