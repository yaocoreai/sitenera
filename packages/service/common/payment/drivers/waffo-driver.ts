import { definePaymentDriver } from "../registry.ts";
import { parseWaffoCheckoutSettings, parseWaffoSourceSettings, validateWaffoCheckoutInput } from "./waffo-config.ts";

export const waffoPaymentDriver = definePaymentDriver({
  key: "waffo",
  settings: {
    label: "Waffo Pancake",
    fields: [
      { key: "enabled", label: "Enable Waffo Pancake", type: "switch", group: "connection" },
      { key: "mode", label: "Mode", type: "select", group: "connection", options: [{ value: "test", label: "Test" }, { value: "live", label: "Live" }] },
      { key: "accountId", label: "Waffo merchant ID", type: "text", group: "connection", placeholder: "MER_..." },
      { key: "storeId", label: "Waffo store ID", type: "text", group: "connection", placeholder: "STO_..." },
      { key: "taxCategory", label: "Tax category", type: "select", group: "connection", options: [
        { value: "saas", label: "Software as a service" }, { value: "digital_goods", label: "Digital goods" }, { value: "software", label: "Standard software" },
        { value: "ebook", label: "E-books" }, { value: "online_course", label: "Online courses" }, { value: "consulting", label: "Consulting" },
        { value: "professional_service", label: "Professional services" },
      ] },
      { key: "apiKey", label: "Waffo RSA private key", type: "secret", group: "credentials", placeholder: "-----BEGIN PRIVATE KEY-----" },
    ],
  },
  capabilities: { oneTime: true, recurring: true, adHocAmount: true, trial: true, refund: "partial", cancellation: ["period_end"] },
  idempotencyWindowMs: 23 * 60 * 60 * 1000,
  checkoutReplaySafety: "idempotent",
  refundReplaySafety: "idempotent",
  singleRefundPerCharge: true,
  cancellationReplaySafety: "idempotent",
  validateCheckoutInput: validateWaffoCheckoutInput,
  parseCheckoutSettings: parseWaffoCheckoutSettings,
  parseSourceSettings: parseWaffoSourceSettings,
  webhook: {
    async receive(deps, input) {
      return (await import("./waffo-notifications.ts")).receiveWaffoWebhook(deps, input);
    },
    async process(deps, webhookId) {
      return (await import("./waffo-notifications.ts")).processWaffoWebhook(deps, webhookId);
    },
  },
  async reconcile(deps, now) {
    return (await import("./waffo-notifications.ts")).reconcileWaffoPayments(deps, now);
  },
  async reconcileSubscription(deps, input) {
    return (await import("./waffo-subscription.ts")).reconcileWaffoSubscription(deps, input);
  },
  load: async () => (await import("./waffo.ts")).createWaffoDriver,
});
