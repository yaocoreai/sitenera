import { Eye, Settings, Star } from "lucide-react";
import { msg, useT } from "@admin/common/i18n";
import { Button } from "@admin/common/ui/button";

export function KeywordActions({ followed, disabled, onDetails, onToggle, onConfigure }: {
  followed: boolean; disabled: boolean; onDetails: () => void; onToggle: () => void; onConfigure?: () => void;
}) {
  const t = useT();
  return <div className="flex items-center justify-center gap-2">
    <Button type="button" variant="outline" size="icon-sm" className="size-7" title={t("Details")} aria-label={t("Details")} onClick={onDetails}>
      <Eye className="size-4" aria-hidden/>
    </Button>
    {onConfigure && <Button type="button" variant="outline" size="icon-sm" className="size-7" title={t("Configuration")} aria-label={t("Configuration")} onClick={onConfigure}>
      <Settings className="size-4" aria-hidden/>
    </Button>}
    <Button type="button" variant="outline" size="icon-sm" className="size-7" disabled={disabled}
    aria-label={t(followed ? msg("Unfollow") : "Follow")} aria-pressed={followed} title={t(followed ? msg("Unfollow") : "Follow")} onClick={onToggle}>
    <Star className="size-4" aria-hidden fill={followed ? "currentColor" : "none"}/>
    </Button>
  </div>;
}
