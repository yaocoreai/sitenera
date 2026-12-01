import { defineQueue } from "./model/definition.ts";

export const defaultQueueDefinition = defineQueue({
  key: "default",
  transport: { maxDeliveryAttempts: 3, deadLetter: true },
});
