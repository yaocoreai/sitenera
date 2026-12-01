import {
  pastedStorageTargets,
  toStorageLogicalPath,
  type FileClipboardMode,
  type PastedStorageEntry,
} from "@admin/features/internal/storage/public";

export type PastedAssetSelection = {
  directoryIds: string[];
  resourceIds: string[];
};

export async function pastedStorageAssetSelection(input: {
  mode: FileClipboardMode;
  targetFolderId?: string | null;
  entries: readonly PastedStorageEntry[];
  result: {
    fileIds: readonly string[];
    fileCopies: readonly { sourceFileId: string; fileId: string }[];
  };
  ensure: (
    fileId: string,
    sourceFileId?: string,
  ) => Promise<{ assetId?: string }>;
}): Promise<PastedAssetSelection> {
  const targets = pastedStorageTargets({
    mode: input.mode,
    targetFolderId: input.targetFolderId,
    entries: input.entries,
    fileCopies: input.result.fileCopies,
  });
  const fileIds =
    input.mode === "copy"
      ? input.result.fileCopies.map((copy) => copy.fileId)
      : input.result.fileIds;
  const sourceByCopy = new Map(
    input.result.fileCopies.map((copy) => [copy.fileId, copy.sourceFileId]),
  );
  const topLevel = new Set(targets.fileIds);
  const ensured = await Promise.all(
    fileIds.map(async (fileId) => {
      const response = await input.ensure(
        fileId,
        input.mode === "copy" ? sourceByCopy.get(fileId) : undefined,
      );
      const assetId = response.assetId ? String(response.assetId) : "";
      return topLevel.has(fileId) && assetId ? assetId : "";
    }),
  );
  return {
    directoryIds: targets.folderPaths
      .map((path) => toStorageLogicalPath(path))
      .filter((id) => id.length > 0),
    resourceIds: ensured.filter((id) => id.length > 0),
  };
}

export { planVirtualAssetPaste } from "./virtual-asset-paste";
export type { VirtualDirectoryNode } from "./virtual-asset-paste";
