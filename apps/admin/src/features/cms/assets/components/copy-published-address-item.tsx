import { toast } from "sonner";

import { t } from "@admin/common/i18n";
import { DropdownMenuItem } from "@admin/common/ui/dropdown-menu";
import { copyTextToClipboard } from "@admin/common/utils/clipboard";

export function copyPublishedAddressItem(address: string) {
  return (
    <DropdownMenuItem
      onClick={() => {
        void copyTextToClipboard(address)
          .then(() => toast.success(t("Published URL copied")))
          .catch((error: unknown) =>
            toast.error(
              error instanceof Error
                ? t(error.message)
                : t("Failed to copy published URL"),
            ),
          );
      }}
    >
      {t("Copy published URL")}
    </DropdownMenuItem>
  );
}
