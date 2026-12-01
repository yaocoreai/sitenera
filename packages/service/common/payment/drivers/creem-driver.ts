import { stripeIdempotencyWindowMs } from "../driver-capabilities.ts";
import { definePaymentDriver } from "../registry.ts";
import { parseCreemCheckoutSettings, parseCreemSourceSettings, validateCreemCheckoutInput } from "./creem-config.ts";

export const creemPaymentDriver = definePaymentDriver({
  key: "creem",
  settings: {
    label: "Creem",
    fields: [
      { key: "enabled", label: "Enable Creem", type: "switch", group: "connection" },
      { key: "mode", label: "Mode", type: "select", group: "connection", options: [{ value: "test", label: "Test" }, { value: "live", label: "Live" }] },
      { key: "accountId", label: "Creem store ID", type: "text", group: "connection" },
      { key: "webhookId", label: "Creem webhook ID", type: "text", group: "connection" },
      { key: "taxCategory", label: "Tax category", type: "select", group: "connection", options: [{ value: "saas", label: "Software as a service" }, { value: "digital-goods-service", label: "Digital goods and services" }, { value: "ebooks", label: "E-books" }] },
      { key: "apiKey", label: "Creem API key", type: "secret", group: "credentials" },
      { key: "webhookSecret", label: "Webhook signing secret", type: "secret", group: "credentials" },
    ],
  },
  capabilities: { oneTime: true, recurring: true, adHocAmount: true, trial: true, refund: "full", cancellation: ["now", "period_end"] },
  idempotencyWindowMs: stripeIdempotencyWindowMs,
  checkoutReplaySafety: "manual",
  refundReplaySafety: "manual",
  cancellationReplaySafety: "manual",
  validateCheckoutInput: validateCreemCheckoutInput,
  parseCheckoutSettings: parseCreemCheckoutSettings,
  parseSourceSettings: parseCreemSourceSettings,
  webhook: {
    async receive(deps, input) {
      return (await import("./creem-notifications.ts")).receiveCreemWebhook(deps, input);
    },
    async process(deps, webhookId) {
      return (await import("./creem-notifications.ts")).processCreemWebhook(deps, webhookId);
    },
  },
  async reconcile(deps, now) {
    return (await import("./creem-notifications.ts")).reconcileCreemPayments(deps, now);
  },
  async reconcileSubscription(deps, input) {
    return (await import("./creem-subscription.ts")).reconcileCreemSubscription(deps, input);
  },
  load: async () => (await import("./creem.ts")).createCreemDriver,
});
