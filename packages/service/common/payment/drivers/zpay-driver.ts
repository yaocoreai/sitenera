import { stripeIdempotencyWindowMs } from "../driver-capabilities.ts";
import { definePaymentDriver } from "../registry.ts";
import { createZPayCheckoutId, parseZPayCheckoutSettings, parseZPaySourceSettings, validateZPayCheckoutInput } from "./zpay-config.ts";

export const zpayPaymentDriver = definePaymentDriver({
  key: "zpay",
  settings: {
    label: "ZPAY",
    fields: [
      { key: "enabled", label: "Enable ZPAY", type: "switch", group: "connection" },
      { key: "mode", label: "Mode", type: "select", group: "connection", options: [{ value: "live", label: "Live" }] },
      { key: "accountId", label: "Merchant ID", type: "text", group: "connection" },
      { key: "channel", label: "Payment channel", type: "select", group: "connection", options: [{ value: "alipay", label: "Alipay" }, { value: "wxpay", label: "WeChat Pay" }] },
      { key: "webhookOrigin", label: "Public site origin", type: "text", group: "connection", placeholder: "https://example.com" },
      { key: "apiKey", label: "Merchant key", type: "secret", group: "credentials" },
    ],
  },
  capabilities: { oneTime: true, recurring: false, adHocAmount: true, trial: false, refund: "full", cancellation: [] },
  idempotencyWindowMs: stripeIdempotencyWindowMs,
  checkoutReplaySafety: "idempotent",
  refundReplaySafety: "manual",
  createCheckoutId: createZPayCheckoutId,
  validateCheckoutInput: validateZPayCheckoutInput,
  parseCheckoutSettings: parseZPayCheckoutSettings,
  parseSourceSettings: parseZPaySourceSettings,
  webhook: {
    path: "/_/public/payment/zpay-notify",
    async receive(deps, input) {
      return (await import("./zpay-webhook.ts")).receiveZPayWebhook(deps, input.body);
    },
    async process(deps, webhookId) {
      return (await import("./zpay-webhook.ts")).processZPayWebhook(deps, webhookId);
    },
  },
  async reconcile(deps, now) {
    return (await import("./zpay-webhook.ts")).reconcileZPayOrders(deps, now);
  },
  load: async () => (await import("./zpay.ts")).createZPayDriver,
});
