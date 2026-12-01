import { s } from "@platform/schema/index.ts";
import { defineJob, defineScheduleModules } from "../queue/service.ts";
import { defineSchedule } from "../schedule/service.ts";

export const paymentReconcileSchedule = defineSchedule({
  key: "payment.reconcile-webhooks", revision: 2, cron: "*/15 * * * *", replaySafety: "idempotent",
});

export const paymentReconcileScheduleModules = defineScheduleModules({
  definitions: [paymentReconcileSchedule], loadHandlers: () => import("./reconciliation.ts"),
});

function reconcileJob(key: string) {
  return defineJob({
    key, revision: 1, delivery: "persistent", defaultQueueKey: "default",
    payloadVersion: 1, maxAttempts: 5, replaySafety: "idempotent",
    payload: s.object({ scheduledAt: s.string().datetime() }),
  });
}

export const webhookRecoveryJob = reconcileJob("payment.recover-webhooks");
export const checkoutStatusJob = reconcileJob("payment.reconcile-stripe-checkouts");
export const refundStatusJob = reconcileJob("payment.reconcile-stripe-refunds");
export const subscriptionStatusJob = reconcileJob("payment.reconcile-stripe-subscriptions");
export const refundRetryJob = reconcileJob("payment.retry-stripe-refunds");
export const cancellationRetryJob = reconcileJob("payment.retry-stripe-cancellations");
export const reconciliationJobs = [webhookRecoveryJob, checkoutStatusJob, refundStatusJob, subscriptionStatusJob, refundRetryJob, cancellationRetryJob] as const;
