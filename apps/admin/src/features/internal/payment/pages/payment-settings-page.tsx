import { PaymentPageShell } from "../components/payment-page-shell";
import { PaymentSettings } from "../components/payment-settings";
import { msg } from "@admin/common/i18n";

export default function PaymentSettingsPage() {
  return <PaymentPageShell title="Settings" description={msg("Configure payment methods and their credentials.")}>
    <PaymentSettings />
  </PaymentPageShell>;
}
