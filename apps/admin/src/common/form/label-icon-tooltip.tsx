import type { ReactElement } from "react";

import { t } from "@admin/common/i18n";
import { Tooltip, TooltipContent, TooltipTrigger } from "@admin/common/ui/tooltip";

export function LabelIconTooltip({
  label,
  children,
}: {
  label: string;
  children: ReactElement;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent>{t(label)}</TooltipContent>
    </Tooltip>
  );
}
