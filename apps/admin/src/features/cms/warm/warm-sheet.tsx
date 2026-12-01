import { Trash2 } from "lucide-react";
import { cmsWarmApi } from "@admin/api/modules/cms-warm";
import { useQuery } from "@tanstack/react-query";
import { t, msg } from "@admin/common/i18n";
import { PageSheet } from "@admin/common/shell/page-sheet";
import { Button } from "@admin/common/ui/button";
import { planWarmScope, useWarmRun, WarmReport, type WarmScope } from "./warm-report";

import { useClearWarmCache } from "./use-clear-warm-cache";

export type { WarmPage } from "./warm-report";

type SheetProps = {
  scope: WarmScope;
  title: string;
  description: string;
  close: () => void;
  clearPageId?: string;
};

export function WarmSheet(props: SheetProps) {
  const control = useWarmRun();
  return <WarmRunSheet {...props} control={control} />;
}

export function WarmRunSheet({ scope, title, description, close, control, clearPageId }: SheetProps & {
  control: ReturnType<typeof useWarmRun>;
}) {
  const { scope: startedScope, run, start, stop } = control;
  const clearCache = useClearWarmCache(async () => {
    if (!clearPageId) throw new Error(msg("Page ID is required"));
    return cmsWarmApi.clearPageCache(clearPageId);
  });
  const counts = useQuery({
    queryKey: ["cms", "warm-sheet-counts", scope.pages?.map(({ id }) => id), scope.locale],
    queryFn: async ({ signal }) => {
      const { targets, planningFailures } = await planWarmScope(scope, signal);
      if (!targets.size && planningFailures.length) throw new Error(planningFailures[0].reason ?? "");
      const totals = new Map<string, number>();
      for (const { locale } of targets.values()) {
        const key = locale.toLowerCase();
        totals.set(key, (totals.get(key) ?? 0) + 1);
      }
      return [...totals].sort(([a], [b]) => a.localeCompare(b)).map(([locale, total]) => ({ locale, total }));
    },
    refetchOnWindowFocus: false,
    retry: false,
  });

  return (
    <PageSheet open onOpenChange={(open) => { if (!open) close(); }}
      size="browser" title={title} description={description} bodyClassName="px-4 pb-6">
      <WarmReport run={run} started={!!startedScope} languageCounts={counts.data ?? []} action={run.running
        ? <Button variant="destructive" onClick={stop}>{t("Stop")}</Button>
        : <div className="flex flex-wrap justify-end gap-2">
          {clearPageId && <Button type="button" variant="outline" disabled={clearCache.isPending} onClick={() => clearCache.mutate()}>
            <Trash2 aria-hidden />
            {t(clearCache.isPending ? msg("Clearing cache…") : msg("Clear cache"))}
          </Button>}
          <Button disabled={clearCache.isPending} onClick={() => start(scope)}>{t("Start now")}</Button>
        </div>} />
      {!startedScope && counts.isError && (
        <p role="alert" className="mx-auto mt-3 w-full max-w-xl text-sm text-destructive">{t(counts.error.message)}</p>
      )}
    </PageSheet>
  );
}
