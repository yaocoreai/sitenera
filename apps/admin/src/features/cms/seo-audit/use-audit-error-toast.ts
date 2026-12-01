import { useEffect } from "react";
import { toast } from "sonner";
import { t } from "@admin/common/i18n";

export function useAuditErrorToast(id: string, message?: string | null) {
  useEffect(() => {
    if (message) toast.error(t(message), { id });
  }, [id, message]);
}
