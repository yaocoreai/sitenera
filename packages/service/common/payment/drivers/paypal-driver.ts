import { definePaymentDriver } from "../registry.ts";
import { parsePayPalCheckoutSettings, parsePayPalSourceSettings, validatePayPalCheckoutInput } from "./paypal-config.ts";

export const paypalPaymentDriver = definePaymentDriver({
  key: "paypal",
  settings: {
    label: "PayPal",
    fields: [
      { key: "enabled", label: "Enable PayPal", type: "switch", group: "connection" },
      { key: "mode", label: "Mode", type: "select", group: "connection", options: [{ value: "test", label: "Test" }, { value: "live", label: "Live" }] },
      { key: "accountId", label: "PayPal client ID", type: "text", group: "connection" },
      { key: "merchantId", label: "Merchant ID", type: "text", group: "connection" },
      { key: "webhookId", label: "PayPal webhook ID", type: "text", group: "connection" },
      { key: "apiKey", label: "PayPal client secret", type: "secret", group: "credentials" },
    ],
  },
  capabilities: { oneTime: true, recurring: true, adHocAmount: true, trial: true, refund: "partial", cancellation: ["now"] },
  idempotencyWindowMs: 5 * 60 * 60 * 1000,
  checkoutReplaySafety: "idempotent",
  refundReplaySafety: "idempotent",
  cancellationReplaySafety: "manual",
  validateCheckoutInput: validatePayPalCheckoutInput,
  parseCheckoutSettings: parsePayPalCheckoutSettings,
  parseSourceSettings: parsePayPalSourceSettings,
  webhook: {
    async receive(deps, input) {
      return (await import("./paypal-notifications.ts")).receivePayPalWebhook(deps, input);
    },
    async process(deps, webhookId) {
      return (await import("./paypal-notifications.ts")).processPayPalWebhook(deps, webhookId);
    },
  },
  async reconcile(deps, now) {
    return (await import("./paypal-notifications.ts")).reconcilePayPalPayments(deps, now);
  },
  async reconcileSubscription(deps, input) {
    return (await import("./paypal-subscription-reconcile.ts")).reconcilePayPalSubscription(deps, input);
  },
  load: async () => (await import("./paypal.ts")).createPayPalDriver,
});
