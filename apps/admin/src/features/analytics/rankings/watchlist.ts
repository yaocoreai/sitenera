import { useEffect } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { trackedKeywordsApi } from "@admin/api/modules/analytics";
import { useAppDataBatch } from "@admin/common/data";
import { keywordsKey, queryKey } from "./connection-forms";
import { msg } from "@admin/common/i18n";

export function useWatchlist() {
  const client = useQueryClient();
  const tracked = useQuery({ queryKey: keywordsKey, queryFn: trackedKeywordsApi.read });
  const save = useMutation({
    mutationFn: (keywords: string[]) => trackedKeywordsApi.save({ keywords, revision: tracked.data!.revision }),
    onSuccess: data => {
      client.setQueryData(keywordsKey, data);
      void client.invalidateQueries({ queryKey });
      void client.invalidateQueries({ queryKey: ["serp-samples"] });
    },
    onError: () => client.invalidateQueries({ queryKey: keywordsKey }),
  });
  return { tracked, save, keywords: tracked.data?.keywords ?? [] };
}

export function useWatchlistSelection<T extends { keyword: string }>(
  rows: readonly T[], rowId: (row: T) => string, watchlist: ReturnType<typeof useWatchlist>, configure?: (keywords: string[]) => void,
) {
  const { rowSelection, retain, reset, tableSelection, selection } = useAppDataBatch();
  const { keywords, save } = watchlist;
  useEffect(() => { retain(new Set(rows.map(rowId))); }, [rows, rowId, retain]);
  const selected = rows.filter(row => rowSelection[rowId(row)]);
  const targets = new Set(selected.map(row => row.keyword).filter(word => keywords.includes(word)));
  function unfollow(words: ReadonlySet<string>) {
    save.mutate(keywords.filter(word => !words.has(word)), { onSuccess: reset });
  }
  return {
    tableSelection: { ...tableSelection, enableRowSelection: true, rowSelectionDisabled: save.isPending },
    selection: selection(selected.length, [...(configure ? [{ key: "configure", label: msg("Configure selected keywords"), disabled: !targets.size || save.isPending, onClick: () => configure([...targets]) }] : []), {
      key: "unfollow", label: msg("Unfollow"), disabled: save.isPending || !targets.size,
      onClick: () => unfollow(targets),
    }]),
    unfollow: (word: string) => unfollow(new Set([word])),
  };
}
