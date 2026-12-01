import type { ReactNode } from "react";

import { StorageFileSelectBinding } from "@admin/common/form/storage-file-select";

import { useManagedStorageFileSelect } from "./hooks/use-managed-storage-file-select";

export function StorageFileSelectProvider({ children }: { children: ReactNode }) {
  return (
    <StorageFileSelectBinding useStorageFileSelect={useManagedStorageFileSelect}>
      {children}
    </StorageFileSelectBinding>
  );
}
