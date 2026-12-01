import { stripeCapabilities, stripeIdempotencyWindowMs } from "../driver-capabilities.ts";
import { definePaymentDriver } from "../registry.ts";
import { parseStripeCheckoutSettings, parseStripeSourceSettings } from "./stripe-config.ts";

export const stripePaymentDriver = definePaymentDriver({
  key: "stripe",
  settings: {
    label: "Stripe",
    fields: [
      { key: "enabled", label: "Enable Stripe", type: "switch", group: "connection" },
      { key: "mode", label: "Mode", type: "select", group: "connection", options: [{ value: "test", label: "Test" }, { value: "live", label: "Live" }] },
      { key: "accountId", label: "Stripe account ID", type: "text", group: "connection", placeholder: "acct_..." },
      { key: "apiKey", label: "Secret API key", type: "secret", group: "credentials", placeholder: "sk_test_..." },
      { key: "webhookSecret", label: "Webhook signing secret", type: "secret", group: "credentials", placeholder: "whsec_..." },
    ],
  },
  capabilities: stripeCapabilities,
  idempotencyWindowMs: stripeIdempotencyWindowMs,
  checkoutReplaySafety: "idempotent",
  refundReplaySafety: "idempotent",
  cancellationReplaySafety: "idempotent",
  parseCheckoutSettings: parseStripeCheckoutSettings,
  parseSourceSettings: parseStripeSourceSettings,
  webhook: {
    async receive(deps, input) {
      return (await import("../webhook.ts")).receiveStripeWebhook(deps, { body: input.body, signature: input.headers.get("stripe-signature") });
    },
    async process(deps, webhookId) {
      return (await import("../webhook.ts")).processStripeWebhook(deps, webhookId);
    },
  },
  async reconcileSubscription(deps, input) {
    return (await import("./stripe-subscription.ts")).reconcileStripeSubscription(deps, input);
  },
  load: async () => (await import("./stripe.ts")).createStripeDriver,
});
