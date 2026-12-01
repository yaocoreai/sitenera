import { useQuery } from "@tanstack/react-query";
import { cmsWarmApi } from "@admin/api/modules/cms-warm";
import { ChevronDown, Trash2 } from "lucide-react";
import { AccessPageGuard } from "@admin/common/access";
import { t, msg } from "@admin/common/i18n";
import { PageHeader } from "@admin/common/shell/page-header";
import { Button } from "@admin/common/ui/button";
import { ButtonGroup, ButtonGroupSeparator } from "@admin/common/ui/button-group";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@admin/common/ui/dropdown-menu";
import { languageDisplayLabel } from "@admin/common/utils/languages";
import { SITE_MENU_NODE_KEY } from "../site/lib/site";
import { useCmsSite } from "../site/site-state";
import { useClearWarmCache } from "./use-clear-warm-cache";
import { useWarmRun, WarmReport } from "./warm-report";

export default function SiteWarmPage() {
  return <AccessPageGuard nodeKey={SITE_MENU_NODE_KEY}><SiteWarm /></AccessPageGuard>;
}

function SiteWarm() {
  const { activeSite, isLoading } = useCmsSite();
  const { scope, run, start, stop } = useWarmRun();
  const clearCache = useClearWarmCache(cmsWarmApi.clearCache);
  const languages = [...new Set([activeSite?.defaultLocale, ...(activeSite?.supportedLocales ?? [])])]
    .filter((value): value is string => Boolean(value));

  const targets = useQuery({
    queryKey: ["cms", "warm-target-counts", activeSite?.id],
    queryFn: async ({ signal }) => {
      const counts = new Map<string, number>();
      const seen = new Set<string>();
      for (const { locale, url } of await cmsWarmApi.targets({}, signal)) {
        if (seen.has(url)) continue;
        seen.add(url);
        const key = locale.toLowerCase();
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
      return counts;
    },
    enabled: !!activeSite,
    refetchOnWindowFocus: false,
  });
  const languageCounts = [...new Set([...languages.map(locale => locale.toLowerCase()), ...(targets.data?.keys() ?? [])])]
    .map(locale => ({ locale, total: targets.data ? targets.data.get(locale) ?? 0 : undefined }));

  const actions = run.running ? (
    <Button variant="destructive" onClick={stop}>{t("Stop")}</Button>
  ) : (
    <div className="flex flex-wrap justify-end gap-2">
      <Button type="button" variant="outline" disabled={clearCache.isPending} onClick={() => clearCache.mutate()}>
        <Trash2 aria-hidden />
        {t(clearCache.isPending ? msg("Clearing cache…") : msg("Clear cache"))}
      </Button>
      <ButtonGroup>
        <Button disabled={clearCache.isPending} onClick={() => start({})}>{t("Start now")}</Button>
        <ButtonGroupSeparator />
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="icon" disabled={clearCache.isPending} aria-label={t("Warm up a specific language")}>
              <ChevronDown />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {languages.map(locale => (
              <DropdownMenuItem key={locale} onSelect={() => start({ locale })}>
                {languageDisplayLabel(locale)}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </ButtonGroup>
    </div>
  );

  return (
    <>
      <PageHeader title={t("Warm up")} description={t("Visit published pages to warm the public site cache.")} />
      {activeSite ? (
        <section className="space-y-3 pt-6">
          <WarmReport run={run} started={!!scope} action={actions} languageCounts={languageCounts} />
          {targets.isError && <p role="alert" className="mx-auto w-full max-w-xl text-sm text-destructive">
            {t("Could not load page counts by language.")}
          </p>}
        </section>
      ) : (
        <p role="status" className="pt-6 text-sm text-muted-foreground">
          {t(isLoading ? msg("Loading site…") : msg("Site could not be loaded"))}
        </p>
      )}
    </>
  );
}
