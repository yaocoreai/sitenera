import { useState } from "react";
import { ALargeSmall } from "lucide-react";

import {
  adminFontSizes,
  readAdminFontSize,
  writeAdminFontSize,
  type AdminFontSizeId,
} from "@admin/common/app/font-size";
import { useT } from "@admin/common/i18n";
import { Button } from "@admin/common/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@admin/common/ui/dropdown-menu";

export function AdminFontSize() {
  const t = useT();
  const [size, setSize] = useState<AdminFontSizeId>(() => readAdminFontSize());
  const select = (value: string) => {
    const next = adminFontSizes.find((item) => item.id === value);
    if (!next) return;
    writeAdminFontSize(next.id);
    setSize(next.id);
  };

  const labels: Record<AdminFontSizeId, string> = { sm: t("Small"), md: t("Default"), lg: t("Large"), xl: t("Extra large") };
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          size="icon-sm"
          className="border-border/70 bg-background/80"
          aria-label={t("Font size")}
        >
          <ALargeSmall className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuRadioGroup value={size} onValueChange={select}>
          {adminFontSizes.map((item) => (
            <DropdownMenuRadioItem key={item.id} value={item.id}>
              {labels[item.id]}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
