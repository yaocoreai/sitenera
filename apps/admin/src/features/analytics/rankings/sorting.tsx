import { useState } from "react";
import type { OnChangeFn, SortingState } from "@tanstack/react-table";
import { AppTableColumnHeader, type AppTableColumnHeaderProps } from "@admin/common/table";

export function sortableHeader(title: string) {
  return {
    enableSorting: true,
    meta: { label: title },
    header: ({ column }: Pick<AppTableColumnHeaderProps, "column">) => <AppTableColumnHeader column={column} title={title} />,
  };
}

export function useRankingSort(initialColumn: string | null, setPage: (page: number) => void) {
  const [sorting, setSorting] = useState<SortingState>(initialColumn ? [{ id: initialColumn, desc: true }] : []);
  const onSortingChange: OnChangeFn<SortingState> = update => {
    setSorting(update);
    setPage(1);
  };
  return { sorting, onSortingChange, manualSorting: true };
}
