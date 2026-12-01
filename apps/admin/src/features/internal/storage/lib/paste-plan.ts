import {
  getParentDirectoryPath,
  joinDirectoryPath,
  normalizeDirectoryPath,
} from "./directory-path";

/** Both paths use the storage browser's normalized form, with `/` as the root. */
export function storageFileCoveredBySelectedFolders(
  folderPath: string,
  selectedFolderPaths: readonly string[],
) {
  return selectedFolderPaths.some(
    (selected) =>
      selected !== "/" &&
      (folderPath === selected || folderPath.startsWith(`${selected}/`)),
  );
}

export type PastedStorageEntry = {
  kind: "file" | "folder";
  id: string;
  name: string;
  folderPath?: string | null;
};

export function pastedStorageTargets(input: {
  mode: "copy" | "move";
  targetFolderId?: string | null;
  entries: readonly PastedStorageEntry[];
  fileCopies: readonly { sourceFileId: string; fileId: string }[];
}) {
  const target = normalizeDirectoryPath(input.targetFolderId);
  const selectedFolders = input.entries
    .filter((entry) => entry.kind === "folder")
    .map((entry) => normalizeDirectoryPath(entry.id));
  const copies = new Map(
    input.fileCopies.map((copy) => [copy.sourceFileId, copy.fileId]),
  );
  const folderPaths: string[] = [];
  const fileIds: string[] = [];
  for (const entry of input.entries) {
    if (entry.kind === "folder") {
      const parent = getParentDirectoryPath(entry.id) ?? "/";
      if (storageFileCoveredBySelectedFolders(parent, selectedFolders)) continue;
      folderPaths.push(joinDirectoryPath(target, entry.name));
      continue;
    }
    const folder = normalizeDirectoryPath(entry.folderPath);
    if (storageFileCoveredBySelectedFolders(folder, selectedFolders)) continue;
    if (input.mode === "copy") {
      const fileId = copies.get(entry.id);
      if (fileId) fileIds.push(fileId);
      continue;
    }
    fileIds.push(entry.id);
  }
  return { folderPaths, fileIds };
}
