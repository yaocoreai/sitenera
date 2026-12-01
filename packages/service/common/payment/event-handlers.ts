import type { Event } from "../event/contracts.ts";
import { defineJobHandler } from "../queue/service.ts";
import { defineBackgroundHandlers } from "../queue/service.ts";
import { paymentEvents, paymentProcessWebhookJob, paymentPublishEventJob } from "./events.ts";
import type { Payment } from "./contracts.ts";

export const handlers = defineBackgroundHandlers([
  defineJobHandler(paymentPublishEventJob, {
    required: ["event"],
    create(capabilities) {
      const events = capabilities.get("event") as Event;
      return async (payload, context) => {
        const event = paymentEvents.find((item) => item.key === payload.event);
        if (!event) throw new TypeError("Unknown payment event");
        await events.publish({
          event,
          payload: payload.data,
          traceId: context.requestId,
          dedupeKey: `${payload.data.objectId}:${payload.data.version}`,
          firstAttempt: "inline",
        });
      };
    },
  }),
  defineJobHandler(paymentProcessWebhookJob, {
    required: ["payment"],
    create(capabilities) {
      const payment = capabilities.get("payment") as Payment;
      return async (payload) => payment.processWebhook(payload.webhookId);
    },
  }),
]);
