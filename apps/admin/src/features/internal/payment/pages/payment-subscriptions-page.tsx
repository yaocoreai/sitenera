import { PaymentPageShell } from "../components/payment-page-shell";
import { PaymentActivity } from "../components/payment-activity";
import { msg } from "@admin/common/i18n";

export default function PaymentSubscriptionsPage() {
  return <PaymentPageShell title="Subscriptions" description={msg("Review payment records and their current status.")}>
    <PaymentActivity kind="subscriptions" />
  </PaymentPageShell>;
}
