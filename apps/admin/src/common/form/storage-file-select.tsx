import { createContext, useContext, type ReactNode } from 'react';

import type { TiptapEditorFile } from '@admin/common/editor/tiptap';

export type StorageFileSelect = {
  selectFile: (type: TiptapEditorFile['type']) => Promise<TiptapEditorFile | null>;
  sheet: ReactNode;
};

const StorageFileSelectContext = createContext<(() => StorageFileSelect) | null>(null);

export function StorageFileSelectBinding({
  useStorageFileSelect,
  children,
}: {
  useStorageFileSelect: () => StorageFileSelect;
  children: ReactNode;
}) {
  return <StorageFileSelectContext.Provider value={useStorageFileSelect}>{children}</StorageFileSelectContext.Provider>;
}

function useEmptyStorageFileSelect(): StorageFileSelect {
  return {
    selectFile: async () => null,
    sheet: null,
  };
}

export function useStorageFileSelect(): StorageFileSelect {
  const useBound = useContext(StorageFileSelectContext);
  return (useBound ?? useEmptyStorageFileSelect)();
}
