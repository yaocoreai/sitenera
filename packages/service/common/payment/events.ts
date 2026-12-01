import { s, type Infer } from "@platform/schema/index.ts";
import { defineEvent } from "../event/service.ts";
import { defineJob } from "../queue/service.ts";

const paymentEventPayload = s.object({
  objectId: s.string().min(1).max(255),
  version: s.integer().min(1),
  subject: s.object({ kind: s.string().min(1).max(255), id: s.string().min(1).max(255) }),
  reference: s.object({ kind: s.string().min(1).max(255), id: s.string().min(1).max(255) }),
});

export type PaymentEventPayload = Infer<typeof paymentEventPayload>;

export const paymentChargeSucceeded = defineEvent({ key: "payment.charge.succeeded", version: 2, delivery: "persistent", maxSubscriberAttempts: 4, payload: paymentEventPayload });
export const paymentChargeFailed = defineEvent({ key: "payment.charge.failed", version: 2, delivery: "persistent", maxSubscriberAttempts: 4, payload: paymentEventPayload });
export const paymentRefundUpdated = defineEvent({ key: "payment.refund.updated", version: 2, delivery: "persistent", maxSubscriberAttempts: 4, payload: paymentEventPayload });
export const paymentSubscriptionUpdated = defineEvent({ key: "payment.subscription.updated", version: 2, delivery: "persistent", maxSubscriberAttempts: 4, payload: paymentEventPayload });

export const paymentEvents = [paymentChargeSucceeded, paymentChargeFailed, paymentRefundUpdated, paymentSubscriptionUpdated] as const;
export const paymentEventNames = ["payment.charge.succeeded", "payment.charge.failed", "payment.refund.updated", "payment.subscription.updated"] as const;

export const paymentPublishEventJob = defineJob({
  key: "payment.publish-event",
  revision: 2,
  delivery: "persistent",
  defaultQueueKey: "default",
  payloadVersion: 1,
  maxAttempts: 4,
  replaySafety: "idempotent",
  payload: s.object({ event: s.enum(paymentEventNames), data: paymentEventPayload }),
});

export const paymentProcessWebhookJob = defineJob({
  key: "payment.process-webhook",
  revision: 1,
  delivery: "persistent",
  defaultQueueKey: "default",
  payloadVersion: 1,
  maxAttempts: 20,
  replaySafety: "idempotent",
  payload: s.object({ webhookId: s.string().min(1).max(255) }),
});
