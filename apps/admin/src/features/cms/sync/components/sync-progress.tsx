import { CircleAlert } from "lucide-react";
import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { useRouter } from "@admin/common/navigation";
import { Button } from "@admin/common/ui/button";
import { Spinner } from "@admin/common/ui/spinner";
import { t, msg } from "@admin/common/i18n";
import { startThemeSync } from "../lib/sync-operation";

export function ThemeSyncProgress({ operation }: { operation?: ReturnType<typeof startThemeSync> }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [error, setError] = useState<string>();

  useEffect(() => {
    if (!operation) return;
    let mounted = true;
    void operation.result.then(() => {
      if (!mounted) return;
      toast.success(t("Theme synced"));
      router.replace("/cms/themes");
    }, (reason: unknown) => {
      if (!mounted) return;
      setError(reason instanceof Error ? reason.message : msg("Theme sync failed. Try again later."));
    });
    return () => { mounted = false; };
  }, [operation, router]);

  return (
    <div className="flex min-h-40 flex-col items-center justify-center gap-3 py-6">
      {!operation ? (
        <>
          <p className="text-center text-sm text-muted-foreground">{t("Start a theme sync from the Theme page.")}</p>
          <Button type="button" onClick={() => router.replace("/cms/themes")}>{t("Back to Theme")}</Button>
        </>
      ) : error === undefined ? (
        <div className="flex flex-col items-center gap-3" role="status">
          <Spinner className="size-12" />
          <p className="text-center text-sm text-muted-foreground">{t("Syncing theme…")}</p>
        </div>
      ) : (
        <>
          <CircleAlert className="size-8 text-destructive" aria-hidden="true" />
          <p className="text-center text-sm text-destructive" role="alert">{t(error)}</p>
          <div className="flex gap-2">
            <Button type="button" variant="outline" onClick={() => router.replace("/cms/themes")}>{t("Back to Theme")}</Button>
            <Button type="button" onClick={() => {
              const next = startThemeSync(queryClient, operation.siteId, operation.mode);
              router.replace(`/cms/sync?mode=${next.mode}`, { themeSyncId: next.id });
            }}>{t("Retry")}</Button>
          </div>
        </>
      )}
    </div>
  );
}
