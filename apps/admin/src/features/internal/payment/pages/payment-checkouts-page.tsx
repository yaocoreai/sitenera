import { PaymentPageShell } from "../components/payment-page-shell";
import { PaymentActivity } from "../components/payment-activity";
import { msg } from "@admin/common/i18n";

export default function PaymentCheckoutsPage() {
  return <PaymentPageShell title={msg("Checkouts")} description={msg("Review payment records and their current status.")}>
    <PaymentActivity kind="checkouts" />
  </PaymentPageShell>;
}
