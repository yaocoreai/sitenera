import { useEffect, useSyncExternalStore } from "react";
import { Languages } from "lucide-react";
import { toast } from "sonner";

import {
  localeNames,
  locales,
  isLocale,
  setLocale,
  useLocale,
  useT,
} from "@admin/common/i18n";
import { readSyncStatus, subscribeSyncStatus } from "@admin/common/i18n/sync";
import { Button } from "@admin/common/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuSeparator,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@admin/common/ui/dropdown-menu";

const translationNoticeId = "admin-language-translation";

function translationStatusLabel(
  status: ReturnType<typeof readSyncStatus>,
  t: ReturnType<typeof useT>,
  notice = false,
) {
  switch (status) {
    case "syncing":
    case "pending":
      return notice
        ? t("Missing translations are generated on demand. They may take a moment and will appear as they’re ready.")
        : t("Translations are arriving as they become available.");
    case "failed":
      return t("Some translations failed.");
    case "retrying":
      return t("Some translations could not be synced. Retrying automatically.");
    case "unavailable":
      return t("Translation sync is unavailable. Retrying automatically.");
    case "offline":
      return t("You are offline. Translations will resume when you reconnect.");
    case "idle":
      return notice ? t("Language changed.") : undefined;
  }
}

function TranslationNotice() {
  const locale = useLocale();
  const t = useT();
  const status = useSyncExternalStore(subscribeSyncStatus, readSyncStatus, readSyncStatus);
  useEffect(() => {
    if (locale === "en") toast.dismiss(translationNoticeId);
  }, [locale]);
  return translationStatusLabel(status, t, true);
}

function TranslationNoticeTitle() {
  const locale = useLocale();
  return <span lang={locale}>{localeNames[locale]}</span>;
}

export function Locale() {
  const locale = useLocale();
  const t = useT();
  const status = useSyncExternalStore(subscribeSyncStatus, readSyncStatus, readSyncStatus);
  const statusLabel = translationStatusLabel(status, t);
  const select = (value: string) => {
    if (!isLocale(value) || value === locale) return;
    setLocale(value);
    if (value === "en") {
      toast.dismiss(translationNoticeId);
    } else {
      toast.info(<TranslationNoticeTitle />, {
        id: translationNoticeId,
        description: <TranslationNotice />,
        duration: 6500,
      });
    }
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          size="icon-sm"
          className="border-border/70 bg-background/80"
          aria-label={t("Language")}
        >
          <Languages className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {statusLabel ? (
          <>
            <DropdownMenuLabel className="max-w-56 whitespace-normal font-normal text-muted-foreground">
              <span role="status">{statusLabel}</span>
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
          </>
        ) : null}
        <DropdownMenuRadioGroup value={locale} onValueChange={select}>
          {locales.map((item) => (
            <DropdownMenuRadioItem key={item} value={item}>
              {localeNames[item]}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
