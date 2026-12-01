import { stripeIdempotencyWindowMs } from "../driver-capabilities.ts";
import { definePaymentDriver } from "../registry.ts";
import { parsePaddleCheckoutSettings, parsePaddleSourceSettings, validatePaddleCheckoutInput } from "./paddle-config.ts";

export const paddlePaymentDriver = definePaymentDriver({
  key: "paddle",
  settings: {
    label: "Paddle",
    fields: [
      { key: "enabled", label: "Enable Paddle", type: "switch", group: "connection" },
      { key: "mode", label: "Mode", type: "select", group: "connection", options: [{ value: "test", label: "Test" }, { value: "live", label: "Live" }] },
      { key: "accountId", label: "Notification destination ID", type: "text", group: "connection", placeholder: "ntfset_..." },
      { key: "checkoutPage", label: "Approved checkout page URL", type: "text", group: "connection", placeholder: "https://example.com/checkout" },
      { key: "clientToken", label: "Client-side token", type: "text", group: "connection", placeholder: "test_..." },
      { key: "taxCategory", label: "Tax category", type: "select", group: "connection", options: [
        { value: "saas", label: "Software as a service" }, { value: "digital-goods", label: "Digital goods" }, { value: "ebooks", label: "E-books" },
        { value: "implementation-services", label: "Implementation services" }, { value: "professional-services", label: "Professional services" },
        { value: "software-programming-services", label: "Software programming services" }, { value: "standard", label: "Standard software" },
        { value: "training-services", label: "Training services" }, { value: "website-hosting", label: "Website hosting" },
      ] },
      { key: "apiKey", label: "Paddle API key", type: "secret", group: "credentials" },
      { key: "webhookSecret", label: "Webhook signing secret", type: "secret", group: "credentials" },
    ],
  },
  capabilities: { oneTime: true, recurring: true, adHocAmount: true, trial: true, refund: "partial", cancellation: ["now", "period_end"] },
  idempotencyWindowMs: stripeIdempotencyWindowMs,
  checkoutReplaySafety: "manual",
  refundReplaySafety: "manual",
  cancellationReplaySafety: "manual",
  validateCheckoutInput: validatePaddleCheckoutInput,
  parseCheckoutSettings: parsePaddleCheckoutSettings,
  parseSourceSettings: parsePaddleSourceSettings,
  webhook: {
    async receive(deps, input) {
      return (await import("./paddle-notifications.ts")).receivePaddleWebhook(deps, input);
    },
    async process(deps, webhookId) {
      return (await import("./paddle-notifications.ts")).processPaddleWebhook(deps, webhookId);
    },
  },
  async reconcile(deps, now) {
    return (await import("./paddle-notifications.ts")).reconcilePaddlePayments(deps, now);
  },
  async reconcileSubscription(deps, input) {
    return (await import("./paddle-subscription.ts")).reconcilePaddleSubscriptionWithReader(deps, input);
  },
  load: async () => (await import("./paddle.ts")).createPaddleDriver,
});
