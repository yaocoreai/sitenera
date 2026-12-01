import { useCallback, useMemo, useRef, useState } from "react";
import type { OnChangeFn, RowSelectionState } from "@tanstack/react-table";

import type {
  AppDataToolbarAction,
  AppDataToolbarSelectionProps,
} from "@admin/common/data/types";

export interface AppDataBatchFailure<T> {
  item: T;
  error: unknown;
}

export interface AppDataBatchRunOptions<T, R = void> {
  items: readonly T[];
  confirm?: () => Promise<boolean>;
  prepare?: (items: readonly T[]) => readonly T[];
  execute: (item: T) => Promise<R>;
  onSettled?: (
    succeeded: readonly R[],
    failure?: AppDataBatchFailure<T>,
  ) => void | Promise<void>;
}

export interface AppDataBatchRunResult<R> {
  cancelled: boolean;
  succeeded: R[];
  error?: unknown;
}

export function isBatchActionDisabled(action: AppDataToolbarAction, count: number) {
  return Boolean(action.disabled) || (action.requiresSelection !== false && count <= 0);
}

export function isBatchMenuDisabled(selection: AppDataToolbarSelectionProps) {
  return !(selection.onClear && selection.count > 0)
    && !selection.actions?.some((action) => !isBatchActionDisabled(action, selection.count));
}

/** Keep the cached row when it is still listed, so a confirm dialog does not send a stale revision. */
export function latestListedRows<T extends { id: string }>(
  listed: readonly T[] | undefined,
  items: readonly T[],
): T[] {
  if (!listed) return [...items];
  const byId = new Map(listed.map((row) => [row.id, row]));
  return items.flatMap((item) => {
    const latest = byId.get(item.id);
    return latest ? [latest] : [];
  });
}

export function useAppDataBatch() {
  const [rowSelection, setRowSelection] = useState<RowSelectionState>({});
  const [pending, setPending] = useState(false);
  const lock = useRef(false);

  const isLocked = useCallback(() => lock.current, []);

  const reset = useCallback(() => {
    setRowSelection({});
  }, []);

  const dropIds = useCallback((ids: readonly string[]) => {
    if (!ids.length) return;
    setRowSelection((current) => {
      let changed = false;
      const next = { ...current };
      for (const id of ids) {
        if (!next[id]) continue;
        delete next[id];
        changed = true;
      }
      return changed ? next : current;
    });
  }, []);

  const retain = useCallback((ids: ReadonlySet<string>) => {
    setRowSelection((current) => {
      let changed = false;
      const next: RowSelectionState = {};
      for (const [id, selected] of Object.entries(current)) {
        if (selected && ids.has(id)) next[id] = true;
        else changed = true;
      }
      return changed ? next : current;
    });
  }, []);

  const onRowSelectionChange = useCallback<OnChangeFn<RowSelectionState>>(
    (updater) => {
      if (lock.current) return;
      setRowSelection(updater);
    },
    [],
  );

  const run = useCallback(
    async <T, R>(
      options: AppDataBatchRunOptions<T, R>,
    ): Promise<AppDataBatchRunResult<R>> => {
      if (!options.items.length || lock.current) {
        return { cancelled: true, succeeded: [] };
      }
      lock.current = true;
      setPending(true);
      const succeeded: R[] = [];
      let failure: AppDataBatchFailure<T> | undefined;
      try {
        if (options.confirm && !(await options.confirm())) {
          return { cancelled: true, succeeded };
        }
        const pendingItems = options.prepare
          ? options.prepare(options.items)
          : options.items;
        for (const item of pendingItems) {
          try {
            succeeded.push(await options.execute(item));
          } catch (error) {
            failure = { item, error };
            break;
          }
        }
        await options.onSettled?.(succeeded, failure);
        return { cancelled: false, succeeded, error: failure?.error };
      } finally {
        lock.current = false;
        setPending(false);
      }
    },
    [],
  );

  const guard = useCallback(async (task: () => Promise<void>) => {
    if (lock.current) return;
    lock.current = true;
    setPending(true);
    try {
      await task();
    } finally {
      lock.current = false;
      setPending(false);
    }
  }, []);

  const selection = useCallback(
    (
      count: number,
      actions: AppDataToolbarAction[],
      onClear?: () => void,
    ): AppDataToolbarSelectionProps | undefined => {
      if (count <= 0 || actions.length === 0) return undefined;
      return {
        count,
        actions: actions.map((action) => ({
          ...action,
          disabled: pending || Boolean(action.disabled),
        })),
        onClear: pending ? undefined : (onClear ?? reset),
      };
    },
    [pending, reset],
  );

  const tableSelection = useMemo(
    () => ({
      rowSelection,
      enableMultiRowSelection: true as const,
      rowSelectionDisabled: isLocked,
      onRowSelectionChange,
    }),
    [isLocked, onRowSelectionChange, pending, rowSelection],
  );

  return {
    rowSelection,
    setRowSelection,
    pending,
    isLocked,
    reset,
    dropIds,
    retain,
    onRowSelectionChange,
    tableSelection,
    selection,
    run,
    guard,
  };
}
