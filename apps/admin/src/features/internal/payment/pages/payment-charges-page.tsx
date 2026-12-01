import { PaymentPageShell } from "../components/payment-page-shell";
import { PaymentActivity } from "../components/payment-activity";
import { msg } from "@admin/common/i18n";

export default function PaymentChargesPage() {
  return <PaymentPageShell title={msg("Charges")} description={msg("Review payment records and their current status.")}>
    <PaymentActivity kind="charges" />
  </PaymentPageShell>;
}
