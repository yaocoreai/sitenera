import { toast } from "sonner";

import { isRevisionConflict } from "@admin/api/http/error-details";
import { isCommentSettingsConflict, toErrorMessage } from "../lib/comment-admin";
import { t } from "@admin/common/i18n";


export function reportCommentError(
  error: unknown,
  fallback: string,
  refresh?: () => Promise<unknown>,
  settings = false,
) {
  const conflict = settings
    ? isCommentSettingsConflict(error) || isRevisionConflict(error)
    : isRevisionConflict(error);
  if (conflict) {
    toast.error(t("This was updated elsewhere. Refresh and try again."));
    if (refresh) void refresh();
    return;
  }
  toast.error(toErrorMessage(error, fallback));
}
