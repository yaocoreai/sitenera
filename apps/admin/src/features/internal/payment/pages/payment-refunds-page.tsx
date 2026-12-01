import { PaymentPageShell } from "../components/payment-page-shell";
import { PaymentActivity } from "../components/payment-activity";
import { msg } from "@admin/common/i18n";

export default function PaymentRefundsPage() {
  return <PaymentPageShell title={msg("Refunds")} description={msg("Review payment records and their current status.")}>
    <PaymentActivity kind="refunds" />
  </PaymentPageShell>;
}
