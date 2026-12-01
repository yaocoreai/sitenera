import { Button } from "@admin/common/ui/button";
import { Spinner } from "@admin/common/ui/spinner";
import type { EditorPhase } from "../editor/lifecycle";
import { t, msg } from "@admin/common/i18n";

export function EditorInitOverlay({
  phase,
  error,
  onRetry,
}: Readonly<{
  phase: Exclude<EditorPhase, "ready">;
  error?: string;
  onRetry: () => void;
}>) {
  return (
    <div className="absolute inset-0 z-20 grid place-items-center bg-background/80">
      {phase === "init" ? (
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Spinner />
          {t("Loading theme")}</div>
      ) : (
        <div className="flex max-w-sm flex-col items-center gap-3 px-6 text-center">
          <p className="text-sm text-destructive">{t(error ?? msg("Unable to load the theme"))}</p>
          <Button onClick={onRetry} type="button" variant="outline">{t("Retry")}</Button>
        </div>
      )}
    </div>
  );
}
