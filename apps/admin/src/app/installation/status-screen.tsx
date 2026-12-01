import { useT } from "@admin/common/i18n";

export function InstallStatusChecking() {
  const t = useT();
  return (
    <div className="flex min-h-screen items-center justify-center bg-background text-sm text-muted-foreground">
      {t("Checking installation status...")}
    </div>
  );
}

export function InstallStatusError({ onRetry }: { onRetry: () => void }) {
  const t = useT();
  return (
    <main className="flex min-h-screen items-center justify-center bg-background p-6">
      <div className="flex max-w-md flex-col items-center gap-4 text-center">
        <h1 className="text-xl font-semibold">{t("Unable to check installation status")}</h1>
        <p className="text-sm text-muted-foreground">
          {t("The administration service could not reach the Site API. Check the API origin and try again.")}
        </p>
        { }
        <button
          className="inline-flex h-9 shrink-0 items-center justify-center gap-2 rounded-md bg-primary px-4 py-2 text-sm font-medium whitespace-nowrap text-primary-foreground transition-all outline-none hover:bg-primary/90 focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50"
          type="button"
          onClick={onRetry}
        >
          {t("Try again")}
        </button>
      </div>
    </main>
  );
}
