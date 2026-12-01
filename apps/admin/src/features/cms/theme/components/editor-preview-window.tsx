import { ExternalLink } from "lucide-react";
import { t } from "@admin/common/i18n";
import { Button } from "@admin/common/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@admin/common/ui/tooltip";

export function PreviewWindowButton({ disabled, onOpen }: Readonly<{ disabled?: boolean; onOpen: () => void }>) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          aria-label={t("Open in a new window")}
          className="cursor-pointer"
          disabled={disabled}
          onClick={onOpen}
          size="icon-xs"
          type="button"
          variant="outline"
        >
          <ExternalLink className="size-3.5" />
        </Button>
      </TooltipTrigger>
      <TooltipContent>{t("Open in a new window")}</TooltipContent>
    </Tooltip>
  );
}
