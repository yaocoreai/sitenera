import { deletePublicStorageFolder } from "@admin/features/internal/storage/public";
import { isMissingStorageFolder } from "./storage-folder-error.ts";

export async function deleteStorageFolderIfPresent(
  path: string,
  mountKey?: string,
) {
  try {
    await deletePublicStorageFolder(path, mountKey);
  } catch (error) {
    if (isMissingStorageFolder(error)) return;
    throw error;
  }
}
