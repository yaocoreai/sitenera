import { paymentStatusLabel } from "../lib/status";
import { Badge } from "@admin/common/ui/badge";

const successful = new Set(["completed", "succeeded", "active", "processed"]);
const attention = new Set(["failed", "past_due", "unknown", "needs_reconciliation"]);
const inactive = new Set(["canceled", "expired", "ended", "paused"]);

export function PaymentStatus({ value }: { value: string }) {
  const variant = attention.has(value) ? "destructive" : successful.has(value) ? "default" : inactive.has(value) ? "outline" : "secondary";
  return <Badge variant={variant}>{paymentStatusLabel(value)}</Badge>;
}
