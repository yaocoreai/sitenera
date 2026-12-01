import { t } from "@admin/common/i18n";

const labels: Record<string, () => string> = {
  creating: () => t("creating"),
  open: () => t("open"),
  completed: () => t("completed"),
  expired: () => t("expired"),
  failed: () => t("failed"),
  unknown: () => t("unknown"),
  pending: () => t("pending"),
  succeeded: () => t("succeeded"),
  trialing: () => t("trialing"),
  active: () => t("active"),
  past_due: () => t("past due"),
  paused: () => t("paused"),
  canceled: () => t("canceled"),
  ended: () => t("ended"),
  received: () => t("received"),
  retry: () => t("retry"),
  processed: () => t("processed"),
  needs_reconciliation: () => t("needs reconciliation"),
  draft: () => t("draft"),
  finalizing: () => t("finalizing"),
  sending: () => t("sending"),
  sent: () => t("sent"),
};

export function paymentStatusLabel(status: string) {
  return labels[status]?.() ?? status;
}
